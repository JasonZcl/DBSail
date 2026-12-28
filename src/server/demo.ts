import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, existsSync, renameSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

const ddl = `
CREATE TABLE categories(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE products(
  id INTEGER PRIMARY KEY, sku TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL, category_id INTEGER REFERENCES categories(id),
  price NUMERIC NOT NULL CHECK (price >= 0), stock INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE customers(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL,
  email TEXT UNIQUE, tier TEXT NOT NULL DEFAULT '普通会员',
  joined_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE orders(
  id INTEGER PRIMARY KEY, order_no TEXT NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  amount NUMERIC NOT NULL CHECK(amount >= 0),
  status TEXT NOT NULL, channel TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE order_items(
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL CHECK(quantity > 0), price NUMERIC NOT NULL
);
CREATE TABLE payments(
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id),
  method TEXT NOT NULL, amount NUMERIC NOT NULL, paid_at DATETIME
);
CREATE TABLE shipments(
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id),
  carrier TEXT NOT NULL, tracking_no TEXT UNIQUE, shipped_at DATETIME
);
CREATE TABLE reviews(
  id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id),
  customer_id INTEGER NOT NULL REFERENCES customers(id), rating INTEGER CHECK(rating BETWEEN 1 AND 5),
  content TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_orders_customer ON orders(customer_id);
CREATE INDEX idx_orders_date ON orders(created_at DESC);
CREATE INDEX idx_order_items_order ON order_items(order_id);
CREATE INDEX idx_payments_order ON payments(order_id);
CREATE VIEW v_daily_sales AS
  SELECT DATE(created_at) AS day, COUNT(*) AS orders, ROUND(SUM(amount), 2) AS sales
  FROM orders WHERE status NOT IN ('已取消', '已退款', '待付款') GROUP BY day;
CREATE VIEW v_customer_stats AS
  SELECT c.id, c.name, c.city, COUNT(o.id) AS orders, COALESCE(ROUND(SUM(o.amount),2),0) AS total
  FROM customers c LEFT JOIN orders o ON c.id = o.customer_id AND o.status = '已完成' GROUP BY c.id;
`

function populate(db: DatabaseSync) {
  db.exec('BEGIN IMMEDIATE;' + ddl)
  const cities = [
    '上海',
    '北京',
    '杭州',
    '深圳',
    '成都',
    '广州',
    '南京',
    '武汉',
    '西安',
    '苏州',
    '厦门',
    '重庆',
    '宁波',
    '青岛',
    '长沙',
    '济南',
  ]
  const names = [
    '林知夏',
    '陈以安',
    '周子涵',
    '张楠',
    '王一帆',
    '赵晨',
    '许清和',
    '李昕',
    '沈宁',
    '刘思远',
    '郑晓雨',
    '杨可',
    '顾言',
    '吴嘉欣',
    '唐博文',
    '马书瑶',
    '黄涛',
    '胡安然',
    '肖扬',
    '方明月',
    '韩嘉',
    '何梓轩',
    '宋子墨',
    '杜嘉宁',
  ]
  const cats = ['数码配件', '办公文具', '咖啡器具', '户外旅行', '家居生活']
  const products: [string, number, number][] = [
    ['轻羽机械键盘', 1, 399],
    ['无线降噪耳机', 1, 699],
    ['随行笔记本', 2, 39.9],
    ['便携咖啡杯', 3, 129],
    ['手冲咖啡壶', 3, 238],
    ['旅行双肩包', 4, 329],
    ['折叠露营椅', 4, 189],
    ['羊毛毡桌垫', 2, 69],
    ['智能阅读灯', 5, 259],
    ['磁吸充电器', 1, 159],
    ['帆布收纳袋', 4, 49.9],
    ['原木置物架', 5, 299],
    ['迷你蓝牙音箱', 1, 199],
    ['精密电子秤', 3, 99],
    ['玻璃花器', 5, 89.5],
    ['铝合金支架', 1, 169],
  ]
  const status = [
    '已完成',
    '已发货',
    '待付款',
    '已完成',
    '已付款',
    '已取消',
    '已完成',
    '已发货',
    '已退款',
    '已完成',
    '已付款',
    '已完成',
    '已发货',
  ]
  const channels = ['小程序', '天猫', '京东', '官网', '抖音', '线下门店', '小程序']
  const now = Date.now() - 5 * 60 * 1000
  const stamp = (time: number) => {
    const d = new Date(time)
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace('T', ' ')
  }
  const category = db.prepare('INSERT INTO categories VALUES (?,?)')
  cats.forEach((n, i) => category.run(i + 1, n))
  const prod = db.prepare('INSERT INTO products VALUES (?,?,?,?,?,?,1)')
  products.forEach(([name, c, price], i) =>
    prod.run(i + 1, 'SKU-' + (20001 + i), name, c, price, (87 * i + 65) % 360),
  )
  const customer = db.prepare('INSERT INTO customers VALUES (?,?,?,?,?,?)')
  names.forEach((n, i) =>
    customer.run(
      i + 1,
      n,
      cities[i % cities.length],
      `user${i + 1}@example.org`,
      ['金卡会员', '普通会员', '银卡会员'][i % 3],
      stamp(now - (338 + i * 3) * 86400000),
    ),
  )
  const order = db.prepare('INSERT INTO orders VALUES (?,?,?,?,?,?,?)')
  const item = db.prepare('INSERT INTO order_items VALUES (NULL,?,?,?,?)')
  const pay = db.prepare('INSERT INTO payments VALUES (NULL,?,?,?,?)')
  const ship = db.prepare('INSERT INTO shipments VALUES (NULL,?,?,?,?)')
  const review = db.prepare('INSERT INTO reviews VALUES (NULL,?,?,?,?,?)')
  for (let i = 0; i < 520; i++) {
    const id = 520 - i,
      cid = ((i * 5) % names.length) + 1
    const time = now - (i * 670 + ((i * i * 97) % 573) + Math.max(0, i - 18) * 12600) * 1000
    const when = stamp(time),
      state = status[i % status.length]
    const items = Array.from({ length: ((i * 7) % 3) + 1 }, (_, j) => {
      const idx = (i * 3 + j * 5) % products.length
      return [idx + 1, 1 + ((i + j) % 2), products[idx][2]]
    })
    const total = Math.round(items.reduce((sum, [, q, p]) => sum + q * p, 0) * 100) / 100
    order.run(
      id,
      `SO-${when.slice(2, 10).replaceAll('-', '')}${String(1000 + id).slice(-4)}`,
      cid,
      total,
      state,
      channels[i % channels.length],
      when,
    )
    for (const [p, q, price] of items) item.run(id, p, q, price)
    if (state !== '待付款' && state !== '已取消')
      pay.run(id, ['微信支付', '支付宝', '银行卡'][i % 3], total, stamp(time + 73000))
    if (state === '已完成' || state === '已发货')
      ship.run(id, ['顺丰', '京东物流', '中通'][i % 3], 'SF' + (720000012340 + id), stamp(time + 200000))
    if (state === '已完成' && i > 40)
      review.run(
        items[0][0],
        cid,
        5 - (i % 3),
        ['包装很好，使用方便。', '符合预期。', null, '值得推荐。'][i % 4],
        stamp(time + 86400000 * 3),
      )
  }
  db.exec('COMMIT')
}

export function seedDemo(file: string, reset = false) {
  if (!reset && existsSync(file)) return
  mkdirSync(dirname(file), { recursive: true })
  const temp = file + '.' + randomUUID()
  try {
    const db = new DatabaseSync(temp)
    try {
      populate(db)
    } finally {
      db.close()
    }
    if (reset && existsSync(file)) {
      // Users can add their own objects in the demo. Preserve the previous file.
      const old = file + '.' + Date.now() + '.bak'
      renameSync(file, old)
      try {
        renameSync(temp, file)
      } catch (e) {
        renameSync(old, file)
        throw e
      }
    } else {
      renameSync(temp, file)
    }
  } finally {
    rmSync(temp, { force: true })
  }
}
