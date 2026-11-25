-- Факт согласия на обработку ПД (152-ФЗ): когда и с какой редакцией документов
ALTER TABLE orders ADD COLUMN IF NOT EXISTS consent_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS consent_version TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS consent_at TIMESTAMPTZ;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS consent_version TEXT;
