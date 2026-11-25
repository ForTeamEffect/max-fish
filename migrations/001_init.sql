-- Клиенты (из MAX / Telegram / браузера)
CREATE TABLE IF NOT EXISTS customers (
  id            BIGSERIAL PRIMARY KEY,
  platform      TEXT NOT NULL CHECK (platform IN ('max', 'telegram', 'web')),
  external_id   TEXT NOT NULL,            -- id пользователя в мессенджере
  first_name    TEXT,
  last_name     TEXT,
  username      TEXT,
  phone         TEXT,
  phone_verified BOOLEAN NOT NULL DEFAULT FALSE, -- телефон пришёл из мессенджера, а не введён руками
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (platform, external_id)
);

CREATE TABLE IF NOT EXISTS categories (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  sort       INT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS products (
  id           SERIAL PRIMARY KEY,
  category_id  INT REFERENCES categories(id) ON DELETE SET NULL,
  name         TEXT NOT NULL,
  description  TEXT,
  price        NUMERIC(10,2) NOT NULL CHECK (price >= 0), -- цена за единицу
  unit         TEXT NOT NULL DEFAULT 'кг',               -- кг / шт / уп
  step         NUMERIC(10,3) NOT NULL DEFAULT 1,         -- шаг количества (0.5 кг)
  min_qty      NUMERIC(10,3) NOT NULL DEFAULT 1,
  image_url    TEXT,
  in_stock     BOOLEAN NOT NULL DEFAULT TRUE,
  sort         INT NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS orders (
  id              BIGSERIAL PRIMARY KEY,
  customer_id     BIGINT NOT NULL REFERENCES customers(id),
  platform        TEXT NOT NULL,
  customer_name   TEXT NOT NULL,
  phone           TEXT NOT NULL,
  delivery_type   TEXT NOT NULL CHECK (delivery_type IN ('pickup', 'delivery')),
  address         TEXT,
  desired_time    TEXT,
  comment         TEXT,
  total           NUMERIC(12,2) NOT NULL,
  payment_method  TEXT NOT NULL CHECK (payment_method IN ('sbp', 'on_receipt')),
  payment_status  TEXT NOT NULL DEFAULT 'none'
                  CHECK (payment_status IN ('none', 'pending', 'succeeded', 'canceled', 'refunded')),
  payment_id      TEXT,
  payment_url     TEXT,
  status          TEXT NOT NULL DEFAULT 'new'
                  CHECK (status IN ('new', 'confirmed', 'assembling', 'delivering', 'done', 'cancelled')),
  admin_note      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS orders_customer_idx ON orders (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_status_idx ON orders (status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS orders_payment_id_idx ON orders (payment_id) WHERE payment_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS order_items (
  id          BIGSERIAL PRIMARY KEY,
  order_id    BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id  INT REFERENCES products(id) ON DELETE SET NULL,
  name        TEXT NOT NULL,          -- снимок на момент заказа
  price       NUMERIC(10,2) NOT NULL,
  unit        TEXT NOT NULL,
  qty         NUMERIC(10,3) NOT NULL CHECK (qty > 0),
  sum         NUMERIC(12,2) NOT NULL
);

-- Стартовый каталог (можно править в /admin.html)
INSERT INTO categories (id, name, sort) VALUES
  (1, 'Охлаждённая рыба', 1),
  (2, 'Замороженная рыба', 2),
  (3, 'Икра', 3),
  (4, 'Копчёная и солёная', 4),
  (5, 'Морепродукты', 5)
ON CONFLICT (id) DO NOTHING;
SELECT setval('categories_id_seq', (SELECT max(id) FROM categories));

INSERT INTO products (category_id, name, description, price, unit, step, min_qty, sort)
SELECT * FROM (VALUES
  (1, 'Сёмга охлаждённая (тушка)', 'Норвегия, 4–5 кг. Вес уточняется при сборке.', 1890.00, 'кг', 0.5, 1.0, 1),
  (1, 'Форель охлаждённая', 'Карелия, 1–2 кг', 1290.00, 'кг', 0.5, 1.0, 2),
  (1, 'Дорадо', 'Турция, 300–400 г', 890.00, 'кг', 0.5, 0.5, 3),
  (2, 'Минтай б/г', 'Мурманск, с/м', 290.00, 'кг', 1, 1, 1),
  (2, 'Треска филе', 'Без кожи, шоковая заморозка', 990.00, 'кг', 0.5, 0.5, 2),
  (2, 'Кета потрошёная', 'Камчатка', 590.00, 'кг', 1, 1, 3),
  (3, 'Икра горбуши', 'Банка 250 г', 1450.00, 'шт', 1, 1, 1),
  (3, 'Икра кеты', 'Банка 250 г', 1750.00, 'шт', 1, 1, 2),
  (4, 'Скумбрия горячего копчения', '', 690.00, 'кг', 0.5, 0.5, 1),
  (4, 'Сельдь слабосолёная', 'Атлантическая', 390.00, 'кг', 0.5, 0.5, 2),
  (5, 'Креветки 70/90 в/м', 'Упаковка 1 кг', 1190.00, 'уп', 1, 1, 1),
  (5, 'Мидии в раковине', 'Упаковка 1 кг', 690.00, 'уп', 1, 1, 2)
) AS v(category_id, name, description, price, unit, step, min_qty, sort)
WHERE NOT EXISTS (SELECT 1 FROM products);
