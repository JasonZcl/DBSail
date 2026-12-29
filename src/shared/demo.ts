import { tr } from './i18n'
export const sampleQuery = `-- 查看最近订单与客户信息
SELECT o.order_no, c.name AS customer, c.city,
       o.amount, o.status, o.channel, o.created_at
FROM orders AS o
JOIN customers AS c ON c.id = o.customer_id
ORDER BY o.created_at DESC
LIMIT 200;`

export const recipes = [
  {
    get name() {
      return tr('最近订单')
    },
    sql: sampleQuery,
  },
  {
    get name() {
      return tr('各渠道销售额')
    },
    sql: `SELECT channel, COUNT(*) AS orders,
       ROUND(SUM(amount), 2) AS revenue
FROM orders
WHERE status IN ('已完成', '已发货', '已付款')
GROUP BY channel
ORDER BY revenue DESC;`,
  },
  {
    get name() {
      return tr('畅销商品 TOP 10')
    },
    sql: `SELECT p.name AS product, SUM(i.quantity) AS units,
       ROUND(SUM(i.price * i.quantity), 2) AS sales
FROM order_items i
JOIN products p ON p.id = i.product_id
JOIN orders o ON i.order_id = o.id
WHERE o.status = '已完成'
GROUP BY p.id, p.name
ORDER BY sales DESC
LIMIT 10;`,
  },
  {
    get name() {
      return tr('客户消费排名')
    },
    sql: `WITH spend AS (
  SELECT customer_id, SUM(amount) AS total
  FROM orders WHERE status = '已完成'
  GROUP BY customer_id
)
SELECT c.name, c.city, ROUND(s.total, 2) AS amount,
       DENSE_RANK() OVER (ORDER BY s.total DESC) AS ranking
FROM spend s
JOIN customers c ON c.id = s.customer_id
ORDER BY ranking;`,
  },
]
