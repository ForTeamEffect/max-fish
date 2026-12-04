-- Фото к стартовому каталогу (Unsplash License: бесплатно, в т.ч. в коммерческих целях).
-- Только там, где фото ещё не задано, — правки из админки не перетираем.
UPDATE products p SET image_url = v.url
FROM (VALUES
  ('Сёмга охлаждённая (тушка)', '/img/products/1.webp'),
  ('Форель охлаждённая',        '/img/products/2.webp'),
  ('Дорадо',                    '/img/products/3.webp'),
  ('Минтай б/г',                '/img/products/4.webp'),
  ('Треска филе',               '/img/products/5.webp'),
  ('Кета потрошёная',           '/img/products/6.webp'),
  ('Икра горбуши',              '/img/products/7.webp'),
  ('Икра кеты',                 '/img/products/8.webp'),
  ('Скумбрия горячего копчения','/img/products/9.webp'),
  ('Сельдь слабосолёная',       '/img/products/10.webp'),
  ('Креветки 70/90 в/м',        '/img/products/11.webp'),
  ('Мидии в раковине',          '/img/products/12.webp')
) AS v(name, url)
WHERE p.name = v.name AND (p.image_url IS NULL OR p.image_url = '');
