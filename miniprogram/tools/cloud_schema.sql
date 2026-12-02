-- 钱途何在 · 托管云数据库结构（幂等，可重复执行）
--
-- 用途：重建云环境、或排查权限问题时，在云端 SQL 控制台执行本文件。
-- 注意：WorkBuddy 数据库工具使用预编译语句、不支持一次提交多条命令；
--       通过该工具执行时，请按分号拆成单条语句逐条提交。
--       使用 psql 或支持多语句的控制台时，可整份执行。
--
-- 隔离模型：yjz_my_family_codes() 返回「owner_id = auth.uid() 的成员行」所属的家庭码，
--   所有业务表按 family_code 限定读写，家人共享一本账、别家数据不可见。
--
-- 关键约束（勿简化）：yjz_family_members 的读策略必须额外允许 owner_id = auth.uid()。
--   原因：插入用户的第一行成员时，yjz_my_family_codes() 还查不到该行、返回空集；
--   只靠 family_code IN (...) 会让 INSERT ... RETURNING 被读策略拒绝，报
--   42501 / new row violates row-level security policy for table "yjz_family_members"。
--    families 表因读策略含 owner_id 分支而不受此影响，这正是故障只发生在成员表的原因。
--
-- 加入审批：yjz_join_requests 保存「申请加入家庭」的待审记录。申请人（owner_id = auth.uid()）
--   只能读自己的申请、撤回自己的申请，不能改状态；只有 yjz_families.owner_id = auth.uid()
--   的家庭创建者能读本家庭的申请并 UPDATE 为 approved / rejected。
--   family_code 外键既校验家庭码是否存在，又在删除家庭时级联清理申请。
--
-- 账目改删权限：RLS 仍按家庭隔离（分类改名 / 成员改名等维护操作需要级联改写同家庭账目），
--   具体「成员只能改删自己的记录、创建者可改删全部」由 yjz_records_permission_guard 触发器
--   在服务端强制。触发器放行创建者、记录作者，以及只改写维护字段（分类 / 成员名 / 指纹）的
--   级联更新；其余 UPDATE / DELETE 抛 YJZ_NO_RECORD_PERMISSION。

-- 1. 表 ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.yjz_families (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    owner_id TEXT NOT NULL DEFAULT auth.uid(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.yjz_family_members (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    family_code TEXT NOT NULL,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#5B8FF9',
    role TEXT NOT NULL DEFAULT 'member',
    member_uid TEXT,
    owner_id TEXT NOT NULL DEFAULT auth.uid(),
    joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (family_code, name)
);

CREATE TABLE IF NOT EXISTS public.yjz_ledger_records (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    family_code TEXT NOT NULL,
    record_date DATE NOT NULL,
    type TEXT NOT NULL,
    amount BIGINT NOT NULL,
    category TEXT NOT NULL,
    -- 一级 / 二级分类独立成列，导出 CSV 直接读这两列，无需依赖分类表反查
    primary_category TEXT NOT NULL DEFAULT '',
    secondary_category TEXT NOT NULL DEFAULT '',
    member_id BIGINT,
    member_name TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    signature TEXT NOT NULL,
    created_by TEXT DEFAULT auth.uid(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.yjz_categories (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    family_code TEXT NOT NULL,
    key TEXT NOT NULL,
    type TEXT NOT NULL,
    name TEXT NOT NULL,
    level INTEGER NOT NULL DEFAULT 1,
    parent_key TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '#8A9099',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (family_code, key),
    UNIQUE (family_code, type, name)
);

-- 加入申请：owner_id 即申请人 uid（服务端 DEFAULT 决定，端侧不得伪造）。
-- pending 唯一索引防止重复申请；家庭删除时 FK 级联清理申请行。
CREATE TABLE IF NOT EXISTS public.yjz_join_requests (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    family_code TEXT NOT NULL REFERENCES public.yjz_families(code) ON DELETE CASCADE,
    applicant_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
    owner_id TEXT NOT NULL DEFAULT auth.uid(),
    reviewed_at TIMESTAMPTZ,
    reviewed_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.yjz_join_requests IS
    '钱途何在 · 加入家庭申请：申请人提交 pending，家庭创建者审批后成为成员';

-- 2. 所属家庭判定函数（SECURITY DEFINER 避免 members 策略自引用递归）----------

CREATE OR REPLACE FUNCTION public.yjz_my_family_codes()
RETURNS SETOF TEXT LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT DISTINCT fm.family_code
    FROM public.yjz_family_members fm
    WHERE fm.owner_id = auth.uid()
$$;

-- 3. 表权限与行级安全 -------------------------------------------------------

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.yjz_families TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.yjz_family_members TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.yjz_ledger_records TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.yjz_categories TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.yjz_join_requests TO authenticated, anon;
GRANT EXECUTE ON FUNCTION public.yjz_my_family_codes() TO authenticated, anon;

ALTER TABLE public.yjz_families ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.yjz_family_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.yjz_ledger_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.yjz_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.yjz_join_requests ENABLE ROW LEVEL SECURITY;

-- 4. 策略：家庭 -------------------------------------------------------------

DROP POLICY IF EXISTS yjz_families_read ON public.yjz_families;
CREATE POLICY yjz_families_read ON public.yjz_families FOR SELECT TO authenticated, anon
    USING (owner_id = auth.uid() OR code IN (SELECT public.yjz_my_family_codes()));

DROP POLICY IF EXISTS yjz_families_insert ON public.yjz_families;
CREATE POLICY yjz_families_insert ON public.yjz_families FOR INSERT TO authenticated, anon
    WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS yjz_families_update ON public.yjz_families;
CREATE POLICY yjz_families_update ON public.yjz_families FOR UPDATE TO authenticated, anon
    USING (code IN (SELECT public.yjz_my_family_codes()))
    WITH CHECK (code IN (SELECT public.yjz_my_family_codes()));

DROP POLICY IF EXISTS yjz_families_delete ON public.yjz_families;
CREATE POLICY yjz_families_delete ON public.yjz_families FOR DELETE TO authenticated, anon
    USING (owner_id = auth.uid());

-- 5. 策略：成员 -------------------------------------------------------------

-- 本条含 owner_id 分支，是「首行成员可插入」的必要条件，请勿移除。
DROP POLICY IF EXISTS yjz_members_read ON public.yjz_family_members;
CREATE POLICY yjz_members_read ON public.yjz_family_members FOR SELECT TO authenticated, anon
    USING (owner_id = auth.uid() OR family_code IN (SELECT public.yjz_my_family_codes()));

DROP POLICY IF EXISTS yjz_members_insert ON public.yjz_family_members;
CREATE POLICY yjz_members_insert ON public.yjz_family_members FOR INSERT TO authenticated, anon
    WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS yjz_members_update ON public.yjz_family_members;
CREATE POLICY yjz_members_update ON public.yjz_family_members FOR UPDATE TO authenticated, anon
    USING (family_code IN (SELECT public.yjz_my_family_codes()))
    WITH CHECK (family_code IN (SELECT public.yjz_my_family_codes()));

DROP POLICY IF EXISTS yjz_members_delete ON public.yjz_family_members;
CREATE POLICY yjz_members_delete ON public.yjz_family_members FOR DELETE TO authenticated, anon
    USING (family_code IN (SELECT public.yjz_my_family_codes()));

-- 5b. 策略：加入申请（申请人只能读/撤回，创建者才能审批）---------------------
-- 判定创建者用内联 EXISTS 查 yjz_families，不新增 SECURITY DEFINER 函数：
-- yjz_families_read 含 owner_id = auth.uid() 分支，创建者本就能读到自己的家庭行。
DROP POLICY IF EXISTS yjz_join_requests_read ON public.yjz_join_requests;
CREATE POLICY yjz_join_requests_read ON public.yjz_join_requests FOR SELECT TO authenticated, anon
    USING (owner_id = auth.uid()
        OR EXISTS (SELECT 1 FROM public.yjz_families f
                   WHERE f.code = family_code AND f.owner_id = auth.uid()));

DROP POLICY IF EXISTS yjz_join_requests_insert ON public.yjz_join_requests;
CREATE POLICY yjz_join_requests_insert ON public.yjz_join_requests FOR INSERT TO authenticated, anon
    WITH CHECK (owner_id = auth.uid());

-- 只给创建者 UPDATE，申请人不能把自己的申请改成 approved
DROP POLICY IF EXISTS yjz_join_requests_update ON public.yjz_join_requests;
CREATE POLICY yjz_join_requests_update ON public.yjz_join_requests FOR UPDATE TO authenticated, anon
    USING (EXISTS (SELECT 1 FROM public.yjz_families f
                   WHERE f.code = family_code AND f.owner_id = auth.uid()))
    WITH CHECK (EXISTS (SELECT 1 FROM public.yjz_families f
                        WHERE f.code = family_code AND f.owner_id = auth.uid()));

DROP POLICY IF EXISTS yjz_join_requests_delete ON public.yjz_join_requests;
CREATE POLICY yjz_join_requests_delete ON public.yjz_join_requests FOR DELETE TO authenticated, anon
    USING (owner_id = auth.uid()
        OR EXISTS (SELECT 1 FROM public.yjz_families f
                   WHERE f.code = family_code AND f.owner_id = auth.uid()));

-- 6. 策略：账目 -------------------------------------------------------------

DROP POLICY IF EXISTS yjz_records_read ON public.yjz_ledger_records;
CREATE POLICY yjz_records_read ON public.yjz_ledger_records FOR SELECT TO authenticated, anon
    USING (family_code IN (SELECT public.yjz_my_family_codes()));

DROP POLICY IF EXISTS yjz_records_insert ON public.yjz_ledger_records;
CREATE POLICY yjz_records_insert ON public.yjz_ledger_records FOR INSERT TO authenticated, anon
    WITH CHECK (family_code IN (SELECT public.yjz_my_family_codes()));

DROP POLICY IF EXISTS yjz_records_update ON public.yjz_ledger_records;
CREATE POLICY yjz_records_update ON public.yjz_ledger_records FOR UPDATE TO authenticated, anon
    USING (family_code IN (SELECT public.yjz_my_family_codes()))
    WITH CHECK (family_code IN (SELECT public.yjz_my_family_codes()));

DROP POLICY IF EXISTS yjz_records_delete ON public.yjz_ledger_records;
CREATE POLICY yjz_records_delete ON public.yjz_ledger_records FOR DELETE TO authenticated, anon
    USING (family_code IN (SELECT public.yjz_my_family_codes()));

-- 6b. 账目改删权限护栏（服务端强制，RLS 无法区分「用户编辑」与「维护级联」）----
-- 规则：家庭创建者、记录作者（created_by）可任意改删；普通成员仅可改写维护字段
--   （分类名 / 两级分类 / 成员名 / 去重指纹），用于分类改名、删除迁移、成员改名、
--   历史两级分类补齐；不得改金额 / 日期 / 类型 / 备注 / 记录成员 / 归属。
-- auth.uid() 为空（SQL 控制台 / 管理员维护）时直接放行，避免锁死数据修复。
CREATE OR REPLACE FUNCTION public.yjz_guard_record_write()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE
    v_uid TEXT := auth.uid();
    v_owner BOOLEAN := false;
    v_own_member BOOLEAN := false;
BEGIN
    IF v_uid IS NULL THEN
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
    END IF;

    SELECT EXISTS (SELECT 1 FROM public.yjz_families f
                   WHERE f.code = OLD.family_code AND f.owner_id = v_uid)
      INTO v_owner;
    IF v_owner OR OLD.created_by = v_uid THEN
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
    END IF;

    -- 旧数据没有 created_by 时，按记录成员行的 owner_id 兜底认定本人
    IF OLD.created_by IS NULL OR OLD.created_by = '' THEN
        SELECT EXISTS (SELECT 1 FROM public.yjz_family_members m
                       WHERE m.id = OLD.member_id AND m.owner_id = v_uid)
          INTO v_own_member;
        IF v_own_member THEN
            IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
            RETURN NEW;
        END IF;
    END IF;

    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'YJZ_NO_RECORD_PERMISSION' USING ERRCODE = 'P0001';
    END IF;

    IF NEW.family_code = OLD.family_code
       AND NEW.record_date = OLD.record_date
       AND NEW.type = OLD.type
       AND NEW.amount = OLD.amount
       AND NEW.note = OLD.note
       AND NEW.member_id IS NOT DISTINCT FROM OLD.member_id
       AND NEW.created_by IS NOT DISTINCT FROM OLD.created_by THEN
        RETURN NEW;
    END IF;

    RAISE EXCEPTION 'YJZ_NO_RECORD_PERMISSION' USING ERRCODE = 'P0001';
END;
$$;

DROP TRIGGER IF EXISTS yjz_records_permission_guard ON public.yjz_ledger_records;
CREATE TRIGGER yjz_records_permission_guard
    BEFORE UPDATE OR DELETE ON public.yjz_ledger_records
    FOR EACH ROW EXECUTE FUNCTION public.yjz_guard_record_write();

-- 7. 策略：分类标签 ---------------------------------------------------------

DROP POLICY IF EXISTS yjz_categories_read ON public.yjz_categories;
CREATE POLICY yjz_categories_read ON public.yjz_categories FOR SELECT TO authenticated, anon
    USING (family_code IN (SELECT public.yjz_my_family_codes()));

DROP POLICY IF EXISTS yjz_categories_insert ON public.yjz_categories;
CREATE POLICY yjz_categories_insert ON public.yjz_categories FOR INSERT TO authenticated, anon
    WITH CHECK (family_code IN (SELECT public.yjz_my_family_codes()));

DROP POLICY IF EXISTS yjz_categories_update ON public.yjz_categories;
CREATE POLICY yjz_categories_update ON public.yjz_categories FOR UPDATE TO authenticated, anon
    USING (family_code IN (SELECT public.yjz_my_family_codes()))
    WITH CHECK (family_code IN (SELECT public.yjz_my_family_codes()));

DROP POLICY IF EXISTS yjz_categories_delete ON public.yjz_categories;
CREATE POLICY yjz_categories_delete ON public.yjz_categories FOR DELETE TO authenticated, anon
    USING (family_code IN (SELECT public.yjz_my_family_codes()));

-- 8. 索引 -------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_yjz_members_family ON public.yjz_family_members (family_code);
CREATE INDEX IF NOT EXISTS idx_yjz_records_family_date ON public.yjz_ledger_records (family_code, record_date DESC);
CREATE INDEX IF NOT EXISTS idx_yjz_records_signature ON public.yjz_ledger_records (family_code, signature);
CREATE INDEX IF NOT EXISTS idx_yjz_categories_family ON public.yjz_categories (family_code, type, sort_order);
CREATE UNIQUE INDEX IF NOT EXISTS uq_yjz_join_requests_pending
    ON public.yjz_join_requests (family_code, owner_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_yjz_join_requests_family
    ON public.yjz_join_requests (family_code, status, id);
CREATE INDEX IF NOT EXISTS idx_yjz_join_requests_owner
    ON public.yjz_join_requests (owner_id, status);

-- 9. 历史账目两级分类列迁移 -------------------------------------------------
-- 旧表只有 category 一列；新增两列带 DEFAULT ''，旧版端侧不写这两列也能正常插入。
-- 回填时按当前分类树把二级标签拆成「一级 + 二级」，一级标签只填一级列。

ALTER TABLE public.yjz_ledger_records
    ADD COLUMN IF NOT EXISTS primary_category TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS secondary_category TEXT NOT NULL DEFAULT '';

WITH resolved AS (
    SELECT r.id,
           COALESCE(parent.name, r.category) AS primary_name,
           CASE WHEN parent.name IS NOT NULL THEN r.category ELSE '' END AS secondary_name
    FROM public.yjz_ledger_records r
    LEFT JOIN public.yjz_categories child
           ON child.family_code = r.family_code
          AND child.type = r.type
          AND child.name = r.category
          AND child.level = 2
    LEFT JOIN public.yjz_categories parent
           ON parent.family_code = child.family_code
          AND parent.key = child.parent_key
)
UPDATE public.yjz_ledger_records r
   SET primary_category = resolved.primary_name,
       secondary_category = resolved.secondary_name
  FROM resolved
 WHERE r.id = resolved.id
   AND r.primary_category = ''
   AND r.secondary_category = '';
