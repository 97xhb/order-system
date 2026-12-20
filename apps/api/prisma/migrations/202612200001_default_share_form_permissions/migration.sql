-- 新方案默认允许下单人在管理员确认前删除本人报单。
ALTER TABLE "share_forms"
ALTER COLUMN "allow_delete_before_approval" SET DEFAULT true;
