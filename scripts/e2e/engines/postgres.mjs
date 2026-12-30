import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { expect } from '@playwright/test'

// This suite only provisions its own disposable cluster. Never use a configured
// endpoint or a saved connection, even for a read-only profile.
export async function cluster(run, { pg14 = false } = {}) {
  const docker = (args, options = {}) =>
    execFileSync('docker', args, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
      ...options,
    }).trim()
  const password = randomBytes(20).toString('hex')
  const id = docker(
    [
      'run',
      '--rm',
      '--pull=never',
      '-d',
      '-p',
      '127.0.0.1::5432',
      '--tmpfs',
      '/var/lib/postgresql/data',
      '-e',
      'POSTGRES_PASSWORD',
      pg14 ? 'postgres:14.1' : 'postgres:17.12-alpine',
    ],
    { env: { ...process.env, POSTGRES_PASSWORD: randomBytes(20).toString('hex') } },
  )
  assert.match(id, /^[a-f0-9]{64}$/)
  try {
    const target = docker(['port', id, '5432/tcp']).match(/^127\.0\.0\.1:(\d+)$/)
    assert.ok(target)
    for (let i = 0; ; i++) {
      try {
        docker(['exec', id, 'pg_isready', '-U', 'postgres', '-h', '127.0.0.1'])
        break
      } catch (e) {
        if (i > 65) throw e
        await pause(250)
      }
    }
    const sql = (input) =>
      docker(['exec', '-i', id, 'psql', '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres'], {
        input,
      })
    sql(`CREATE ROLE analyst LOGIN PASSWORD '${password}';
      CREATE DATABASE warehouse;
      CREATE DATABASE accounts;
      CREATE DATABASE archived;
      CREATE DATABASE hidden;
      REVOKE CONNECT ON DATABASE hidden FROM PUBLIC;
      \\connect archived
      REVOKE USAGE ON SCHEMA public FROM PUBLIC;
      CREATE SCHEMA "Archive Data" AUTHORIZATION analyst;
      CREATE VIEW "Archive Data".summary AS SELECT 1 AS id;
      \\connect accounts
      CREATE TABLE public.customers (id integer primary key);
      INSERT INTO public.customers VALUES (71);
      GRANT SELECT ON public.customers TO analyst;
      \\connect warehouse
      CREATE TABLE public.customers (id integer primary key);
      INSERT INTO public.customers VALUES (72);
      COMMENT ON COLUMN public.customers.id IS '仓库公开编号';
      GRANT SELECT ON public.customers TO analyst;
      CREATE SCHEMA internal;
      CREATE TABLE internal.hidden (id integer);
      CREATE SCHEMA reports AUTHORIZATION analyst;
      CREATE TABLE reports.orders (id integer) PARTITION BY RANGE (id);
      CREATE TABLE reports.orders_default PARTITION OF reports.orders DEFAULT;
      CREATE TABLE reports.customers (id integer primary key);
      INSERT INTO reports.customers VALUES (73);
      CREATE VIEW reports.latest AS SELECT id FROM reports.customers;
      CREATE MATERIALIZED VIEW reports.totals AS SELECT count(*) AS id FROM reports.customers WITH NO DATA;
      ${Array.from({ length: 27 }, (_, i) => 'CREATE TABLE reports.data_' + i + '(id int);').join('\n')}
      ALTER MATERIALIZED VIEW reports.totals OWNER TO analyst;
      GRANT SELECT ON ALL TABLES IN SCHEMA reports TO analyst;
      GRANT INSERT, UPDATE, DELETE ON reports.customers TO analyst;
    `)
    await run({ password, port: target[1], sql })
  } finally {
    docker(['stop', '--time', '3', id])
  }
}

export async function postgresDirectory({
  page,
  dialog,
  title,
  btn,
  menu,
  stage,
  snap,
  typeSql,
  key,
  cell,
  receiveGenerated,
}) {
  stage('PostgreSQL · 独立的空库、多架构、受限角色和分区表')
  await cluster(async ({ port, password, sql }) => {
    const current = page.locator('.connection-node.current + .schema-tree')
    const d = dialog()
    const target = d.getByLabel('目标数据库')
    const schema = d.getByLabel('目标架构')
    if ((await page.locator('html').getAttribute('data-theme')) !== 'dark') await title('切换主题').click()
    await page.locator('.connection-node').first().click()
    await title('新建连接').click()
    await d.getByText('PostgreSQL', { exact: true }).click()
    await d.getByLabel('连接名称', { exact: true }).fill('postgres')
    await d.getByLabel('端口', { exact: true }).fill(port)
    await d.getByLabel('用户名', { exact: true }).fill('analyst')
    await d.locator('.password-wrap input').first().fill(password)
    await d.locator('input[list=databases]').fill('archived')
    await btn('测试连接').click()
    const database = d.getByLabel('选择数据库', { exact: true })
    const pick = d.getByLabel('选择架构', { exact: true })
    await expect(database.locator('option')).toHaveCount(4)
    await expect(database).not.toContainText('hidden')
    await expect(d.locator('.pg-unavailable')).toContainText('public')
    await expect(btn('保存并连接')).toBeDisabled()
    await pick.selectOption('Archive Data')
    await expect(btn('保存并连接')).toBeEnabled()
    await expect(pick).toHaveValue('Archive Data')
    await expect(pick).toContainText('0 张表 · 1 个视图')
    await database.selectOption('warehouse')
    await expect(pick).toHaveValue('public')
    await expect(pick.locator('option')).toHaveCount(2)
    await pick.selectOption('reports')
    await expect(d.locator('input[list=schemas]')).toHaveValue('reports')
    await database.selectOption('postgres')
    await expect(pick).toHaveValue('public')
    await expect(d.locator('.pg-probe')).toContainText('当前架构没有表或视图')
    await snap('pg-test')
    await btn('保存并连接').click()
    const db = (name) =>
      current
        .locator('.pg-db-node')
        .filter({ has: page.locator('.pg-database .pg-expand[aria-label="' + name + '"]') })
    const node = (name, ns) =>
      db(name)
        .locator('.pg-schema-node')
        .filter({ has: page.locator('.pg-schema .pg-expand[aria-label="' + ns + '"]') })
    const scope = page.locator('.source-schema')
    const source = page.locator('.connection-node').filter({ hasText: 'postgres' })
    const count = source.locator('.pg-count')
    const search = page.getByLabel('搜索导航项')
    const sessions = () => sql("SELECT count(*) FROM pg_stat_activity WHERE usename='analyst'")
    const pid = (name) =>
      sql("SELECT pid FROM pg_stat_activity WHERE usename='analyst' AND datname='" + name + "'")
    await expect(count).toHaveText('4 / 4')
    await expect(current.locator('.pg-empty')).toContainText('新建表')
    await expect(current.locator('.pg-database .tree-title')).toHaveText([
      'accounts',
      'archived',
      'postgres',
      'warehouse',
    ])
    await expect(current.locator('.small-empty')).toHaveCount(0)
    await expect(scope).toContainText('postgres / public')
    await expect.poll(sessions).toBe('1')
    await snap('pg-empty')
    await current.locator('.pg-empty').getByText('搜索对象').click()
    await expect(d.getByLabel('搜索范围')).toContainText('已显示的数据库 (4)')
    await key('Escape')
    await expect(d).toHaveCount(0)
    await expect.poll(sessions).toBe('1')
    stage('PostgreSQL · 在同一数据源展开任意库，浏览不改变查询和手动事务')
    const original = (await page.locator('.tab.active').innerText()).trim()
    await btn('自动提交').click()
    await menu('开启手动事务').click()
    await btn('回滚').waitFor()
    await search.fill('WareHouse')
    await expect(current.locator('.pg-database')).toHaveCount(1)
    await db('warehouse').locator('.pg-database .pg-expand').click()
    const reports = node('warehouse', 'reports')
    await expect(reports.locator('.pg-schema small')).toHaveAttribute('aria-label', '30 张表 · 2 个视图')
    await expect(db('warehouse').locator('.pg-schema')).toHaveCount(2)
    await expect(d).toHaveCount(0)
    await expect(scope).toContainText('postgres / public')
    await expect(btn('回滚')).toBeVisible()
    await search.fill('')
    await db('accounts').locator('.pg-database .pg-expand').click()
    const accounts = node('accounts', 'public')
    await expect(accounts.locator('.tree-object')).toHaveText('customers')
    const accountPid = pid('accounts')
    assert.match(accountPid, /^\d+$/)
    await expect(scope).toContainText('postgres / public')
    await expect(btn('回滚')).toBeVisible()
    await snap('pg-tree')
    stage('PostgreSQL · 复用浏览会话，同名表在标签间隔离')
    const openCustomers = async (branch, value) => {
      await branch.locator('.tree-object[title=customers] .tree-title').dblclick()
      await expect(cell(0)).toHaveText(value)
      await expect(page.locator('.connection-node')).toHaveCount(2)
      await expect(d).toHaveCount(0)
    }
    await openCustomers(accounts, '71')
    assert.equal(pid('accounts'), accountPid)
    const pub = node('warehouse', 'public')
    await pub.locator('.pg-schema .pg-expand').click()
    await openCustomers(pub, '72')
    await reports.locator('.pg-schema .pg-expand').click()
    await expect(reports.locator('.tree-object')).toHaveCount(30)
    await expect(reports.locator('.group-name small')).toHaveText(['30', '2'])
    const reportCustomers = reports.locator('.tree-object[title=customers] .tree-title')
    await reportCustomers.focus()
    await key('Alt+F7')
    await expect(d.locator('.usage-summary b')).toContainText('warehouse / reports')
    await expect(d.locator('.view-usage')).toHaveCount(2)
    await key('Escape')
    await expect(cell(0)).toHaveText('72')
    await reportCustomers.focus()
    await key('F12')
    await expect(page.locator('.table-pane .source-schema')).toContainText('warehouse / reports')
    await expect(page.locator('.meta-table')).toContainText('id')
    await openCustomers(reports, '73')
    await expect(page.locator('.tab').filter({ hasText: 'customers' })).toHaveCount(3)
    await expect(page.locator('.tab-caption small')).toHaveText([
      'accounts / public',
      'warehouse / public',
      'warehouse / reports',
    ])
    await search.fill('customers')
    await expect(current.locator('.tree-object')).toHaveCount(3)
    await snap('pg-same-name')
    await search.fill('')
    stage('PostgreSQL · 当前架构的直接依赖、物化视图定义和未填充提示')
    await key('Alt+F7')
    const dependents = d.locator('.view-usage')
    await expect(dependents).toHaveCount(2)
    await expect(dependents).toContainText(['latest', 'totals'])
    await expect(dependents.first()).toContainText('目录依赖')
    await snap('pg-dependencies')
    await dependents.filter({ hasText: 'totals' }).click()
    const definition = page.locator('.table-pane .ddl-code')
    await expect(definition).toContainText('CREATE MATERIALIZED VIEW "reports"."totals"')
    await expect(definition).toContainText('WITH NO DATA;')
    await page.locator('.table-pane .sub-tabs').getByText('数据', { exact: true }).click()
    await expect(page.locator('.table-pane .empty')).toContainText('物化视图尚未填充')
    await btn('生成刷新 SQL').click()
    await expect(page.locator('.cm-content')).toContainText('REFRESH MATERIALIZED VIEW "reports"."totals";')
    await expect(page.locator('.grid-row,.logs')).toHaveCount(0)
    assert.equal(
      sql(
        "\\connect warehouse\nSELECT ispopulated FROM pg_matviews WHERE schemaname='reports' AND matviewname='totals';",
      ),
      'f',
    )
    await key('ControlOrMeta+Enter')
    await expect(page.locator('.logs')).toContainText('执行成功')
    await page.locator('.tab').filter({ hasText: 'totals' }).filter({ hasNotText: 'refresh' }).click()
    await expect(cell(0)).toHaveText('1')
    await page.locator('.tab.active .tab-close').click()
    await page.locator('.tab').filter({ hasText: 'customers' }).filter({ hasText: 'reports' }).click()
    await expect(cell(0)).toHaveText('73')
    const txCount = source.locator('.pg-tx-count')
    const session = (target) => d.locator('.pg-session').filter({ hasText: target })
    await expect(txCount).toHaveText('1')
    await btn('新增行').click()
    await d.getByLabel('id', { exact: true }).fill('90')
    await d.getByText('暂存', { exact: true }).click()
    await btn('提交 1').click()
    await expect(d).toContainText('warehouse / reports')
    await expect(d.locator('pre')).toContainText('INSERT INTO "reports"."customers"')
    await d.getByText('取消', { exact: true }).click()
    await txCount.click()
    await expect(session('warehouse / reports')).toContainText('表格有待提交的修改')
    await expect(session('warehouse / reports').getByText('释放', { exact: true })).toBeDisabled()
    await d.getByText('关闭', { exact: true }).click()
    await title('撤销上一步  Ctrl+Z').click()
    await expect(btn('提交 1')).toHaveCount(0)
    await expect(cell(0)).toHaveText('73')
    await txCount.click()
    await expect(d.locator('.pg-session')).toHaveCount(4)
    await expect(session('postgres / public')).toContainText('事务中')
    await session('postgres / public').getByText('定位查询').click()
    await expect(page.locator('.tab.active')).toContainText(original)
    await expect(btn('回滚')).toBeVisible()
    await expect(scope).toContainText('postgres / public')
    await scope.click()
    await target.selectOption('warehouse')
    await expect(schema.locator('option[value=reports]')).toContainText('30 张表 · 2 个视图')
    await expect(schema.locator('option[value=public]')).toContainText('1 张表 · 0 个视图')
    await expect(d.getByLabel('新连接名称')).toHaveCount(0)
    await expect(d.getByText('切换当前查询')).toHaveCount(0)
    await expect(d.getByText('添加并连接')).toHaveCount(0)
    stage('PostgreSQL · 手动输入未列出的库，权限不足时保留事务和原目标')
    await d.getByText('手动输入库名').click()
    await target.fill('hidden')
    await expect(d.getByText('新建查询', { exact: true })).toBeDisabled()
    await expect(schema).toHaveCount(0)
    await d.getByText('读取架构').click()
    await expect(d.locator('.inline-error')).toBeVisible()
    await expect(d.getByText('新建查询', { exact: true })).toBeDisabled()
    await expect(scope).toContainText('postgres / public')
    await d.getByText('手动输入库名').click()
    await target.fill('warehouse')
    await target.press('Enter')
    await expect(schema).toHaveValue('public')
    await expect(d.getByText('新建查询', { exact: true })).toBeEnabled()
    await expect(d.getByText('切换当前查询')).toHaveCount(0)
    await d.getByText('取消', { exact: true }).click()
    await expect(scope).toContainText('postgres / public')
    await btn('回滚').click()
    await d.getByText('回滚', { exact: true }).click()
    await btn('自动提交').waitFor()
    stage('PostgreSQL · 选择查询目标，保留 SQL，并直接在架构上新建查询')
    await scope.click()
    await target.selectOption('warehouse')
    await expect(schema).toHaveValue('public')
    await schema.selectOption('reports')
    await snap('pg-scopes')
    await d.getByText('切换当前查询', { exact: true }).click()
    await expect(scope).toContainText('warehouse / reports')
    const query = 'SELECT current_database(),current_schema(),id FROM customers'
    const run = async (name, ns, value) => {
      await page.locator('.cm-content').click()
      await key('ControlOrMeta+Enter')
      await expect(cell(0)).toHaveText(name)
      await expect(cell(1)).toHaveText(ns)
      await expect(cell(2)).toHaveText(value)
    }
    await typeSql(query)
    await run('warehouse', 'reports', '73')
    stage('PostgreSQL · F12 跨架构定位同名表和别名，返回原查询后目标不变')
    for (const sql of ['SELECT id FROM public.customers', 'SELECT c.id FROM "public"."customers" AS c']) {
      await typeSql(sql)
      await key('End')
      await key('F12')
      await expect(page.locator('.table-pane .source-schema')).toContainText('warehouse / public')
      await expect(page.locator('.tab.active')).toContainText('customers')
      await expect(page.locator('.table-pane .meta-table')).toContainText('id')
      await page.locator('.tab').filter({ hasText: original }).click()
      await expect(scope).toContainText('warehouse / reports')
    }
    await typeSql('SELECT id FROM "public"."customers"')
    await key('ControlOrMeta+Enter')
    await expect(cell(0)).toHaveText('72')
    await btn('导出').click()
    await d.getByText('SQL', { exact: true }).click()
    await expect(d.locator('code')).toContainText('"public"."customers"')
    const exported = await receiveGenerated('导出', 'public-customers.sql', true)
    assert.ok(readFileSync(exported, 'utf8').includes('INSERT INTO "public"."customers" ("id") VALUES (72)'))
    await typeSql(query)
    await scope.click()
    await target.selectOption('accounts')
    await expect(schema).toHaveValue('public')
    await d.getByText('切换当前查询', { exact: true }).click()
    await expect(scope).toContainText('accounts / public')
    await expect(page.locator('.cm-content')).toContainText(query)
    await run('accounts', 'public', '71')
    assert.equal(pid('accounts'), accountPid)
    const publicTarget = pub.locator('.pg-schema .pg-expand')
    if (process.argv.includes('--desktop') || process.argv.includes('--mac-web')) {
      await publicTarget.focus()
      await key('ControlOrMeta+Enter')
    } else {
      await publicTarget.click({ button: 'right' })
      await menu('新建查询').click()
    }
    await expect(scope).toContainText('warehouse / public')
    await typeSql(query)
    await run('warehouse', 'public', '72')
    stage('PostgreSQL · 单击其他表不改变菜单目标，事务定位和安全释放空闲会话')
    await accounts.locator('.tree-object .tree-title').click()
    await page.locator('.menubar').getByText('数据库', { exact: true }).click()
    await menu('选择数据库或架构').click()
    await expect(target).toHaveValue('warehouse')
    await expect(schema).toHaveValue('public')
    await d.getByText('取消', { exact: true }).click()
    const next = (await page.locator('.tab.active').innerText()).trim()
    await btn('自动提交').click()
    await menu('开启手动事务').click()
    await expect(txCount).toHaveText('1')
    await page.locator('.tab').filter({ hasText: original }).click()
    await expect(scope).toContainText('accounts / public')
    await txCount.click()
    await expect(session('warehouse / public').getByText('释放', { exact: true })).toBeDisabled()
    await expect(session('warehouse / public')).toContainText('事务中')
    await snap('pg-sessions')
    await session('accounts / public').getByText('释放', { exact: true }).click()
    await btn('释放会话').click()
    await expect(session('accounts / public')).toHaveCount(0)
    await expect.poll(() => pid('accounts')).toBe('')
    await expect(page.locator('.source-picker button.source-schema')).toContainText('accounts / public')
    await expect(page.locator('.source-picker').getByText('连接', { exact: true })).toHaveCount(0)
    await session('warehouse / public').getByText('定位查询').click()
    await expect(btn('回滚')).toBeVisible()
    await btn('回滚').click()
    await d.getByText('回滚', { exact: true }).click()
    await expect(txCount).toHaveCount(0)
    if (page.url().startsWith('http')) {
      stage('PostgreSQL · 延迟切库期间按下运行，原库和新库均不应收到 SQL')
      let release,
        held = 0,
        runs = 0
      const gate = new Promise((resolve) => {
        release = resolve
      })
      const hold = async (route) => {
        const { method } = route.request().postDataJSON()
        if (method === 'connect') {
          held++
          await gate
        }
        if (method === 'execute') runs++
        await route.continue()
      }
      await page.route('**/api', hold)
      try {
        await scope.click()
        await target.selectOption('accounts')
        await expect(schema).toHaveValue('public')
        await d.getByText('切换当前查询', { exact: true }).click()
        await expect.poll(() => held).toBe(1)
        await page.locator('.cm-content').click()
        await key('ControlOrMeta+Enter')
        await pause(200)
        console.log('Execute requests during switch:', runs)
        assert.equal(runs, 0, 'SQL sent to the old database during a pending switch')
        await expect(page.locator('.sql-toolbar .run-button button').first()).toBeDisabled()
        await expect(page.locator('.source-picker[aria-busy=true]')).toContainText('accounts / public')
        await expect(page.locator('.toast')).toContainText('本次 SQL 未执行')
      } finally {
        release()
        await page.unrouteAll({ behavior: 'wait' })
      }
      await expect(scope).toContainText('accounts / public')
      await expect(page.locator('.grid-row')).toHaveCount(0)
      await scope.click()
      await target.selectOption('warehouse')
      await expect(schema).toHaveValue('public')
      await d.getByText('切换当前查询', { exact: true }).click()
      await expect(scope).toContainText('warehouse / public')
    }
    await page.locator('.tab').filter({ hasText: original }).click()
    await expect(page.locator('.cm-content')).toContainText(query)
    await run('accounts', 'public', '71')
    await page.locator('.tab').filter({ hasText: next }).click()
    await expect(page.locator('.connection-node')).toHaveCount(2)
    const savedScript = '保留的只读查询'
    await key('ControlOrMeta+s')
    await d.getByLabel('脚本名称').fill(savedScript)
    await d.getByLabel('脚本名称').press('Enter')
    await expect(d).toHaveCount(0)
    await expect(page.locator('.tab.active')).toContainText(savedScript)
    stage('PostgreSQL · 数据库显示范围、仅视图架构、英文界面与整个数据源断开')
    await count.click()
    await d.locator('.pg-checks').getByLabel('archived').uncheck()
    await d.getByText('应用', { exact: true }).click()
    await expect(count).toHaveText('3 / 4')
    await expect(db('archived')).toHaveCount(0)
    await search.fill('archived')
    await expect(db('archived')).toHaveCount(0)
    await search.fill('')
    await expect(scope).toContainText('warehouse / public')
    await count.click()
    await d.getByText('全选', { exact: true }).click()
    await d.getByText('应用', { exact: true }).click()
    await db('archived').locator('.pg-database .pg-expand').click()
    const archive = node('archived', 'Archive Data')
    await expect(archive.locator('.tree-object')).toHaveText('summary')
    await expect(archive.locator('.small-empty')).toHaveCount(0)
    await expect(archive.locator('.group-name small')).toHaveText(['0', '1'])
    await page.locator('.language-button').click()
    await expect(current.locator('.pg-empty')).toContainText('No tables or views in this schema')
    await snap('pg-en')
    await page.locator('.language-button').click()
    sql(`\\connect archived
      REVOKE SELECT ON pg_catalog.pg_database FROM PUBLIC;
      CREATE VIEW "Archive Data".today AS SELECT 2 AS id;`)
    await db('archived').locator('.pg-database').click({ button: 'right' })
    await menu('刷新结构').click()
    await expect(archive.locator('.group-name small')).toHaveText(['0', '2'])
    await expect(count).toHaveText('4 / 4')
    sql(`\\connect warehouse
      CREATE TABLE public.fresh (id int);
      CREATE VIEW reports.fresh AS SELECT 1 AS id;
      CREATE SCHEMA dashboards AUTHORIZATION analyst;
      CREATE VIEW dashboards."Order Summary" AS SELECT id FROM reports.latest;
      CREATE VIEW dashboards."Monthly" AS SELECT * FROM dashboards."Order Summary";
      GRANT SELECT ON ALL TABLES IN SCHEMA dashboards TO analyst;`)
    await db('warehouse').locator('.pg-database').click({ button: 'right' })
    await menu('刷新结构').click()
    await expect(pub.locator('.group-name small')).toHaveText(['2', '0'])
    await expect(reports.locator('.group-name small')).toHaveText(['30', '3'])
    await expect(node('warehouse', 'dashboards')).toHaveCount(1)
    stage('PostgreSQL · 跨架构补全只按需读取对象，插入含空格的限定名称')
    const hints = page.locator('.cm-tooltip-autocomplete li')
    const code = 'SELECT * FROM dashboards.'
    const sessionCount = sessions()
    await typeSql(code)
    await key('Control+Space')
    const load = hints.filter({ hasText: '读取 dashboards 的表和视图' })
    await expect(load).toBeVisible()
    assert.equal(sessions(), sessionCount)
    await expect(hints.filter({ hasText: 'customers' })).toHaveCount(0)
    await load.click()
    const exact = hints.filter({ hasText: 'Order Summary' })
    await expect(exact).toBeVisible()
    await expect(hints.filter({ hasText: 'customers' })).toHaveCount(0)
    await expect(page.locator('.cm-content')).toHaveText(code)
    await snap('pg-completion')
    await exact.click()
    await expect(page.locator('.cm-content')).toHaveText(code + '"Order Summary"')
    await expect(scope).toContainText('warehouse / public')
    assert.equal(sessions(), sessionCount)
    stage('PostgreSQL · 跨架构依赖路径、仅看间接引用、打开定义和返回原查询')
    await reportCustomers.focus()
    await key('Alt+F7')
    await expect(dependents).toHaveCount(4)
    assert.equal(sessions(), sessionCount)
    await d.getByText('只看间接依赖', { exact: false }).click()
    await expect(dependents).toHaveCount(2)
    await expect(dependents.last().locator('.usage-path')).toContainText(
      'reports / customers → reports / latest → dashboards / Order Summary → dashboards / Monthly',
    )
    await d.getByLabel('筛选引用').fill('latest')
    await expect(dependents).toHaveCount(2)
    await snap('pg-view-paths')
    await d.getByLabel('筛选引用').fill('Monthly')
    await expect(dependents).toHaveCount(1)
    await dependents.click()
    await expect(page.locator('.table-pane .source-schema')).toContainText('warehouse / dashboards')
    await expect(definition).toContainText('CREATE VIEW "dashboards"."Monthly"')
    await page.locator('.tab.active .tab-close').click()
    await expect(scope).toContainText('warehouse / public')
    await expect(page.locator('.cm-content')).toHaveText(code + '"Order Summary"')
    await typeSql(query)
    const schemaCount = db('warehouse').locator('.pg-database .pg-count')
    await expect(schemaCount).toHaveText('3 / 3')
    await schemaCount.click()
    await expect(d).toContainText('选择显示的架构')
    await d.locator('.pg-checks').getByLabel('dashboards').uncheck()
    await d.getByText('应用', { exact: true }).click()
    await expect(schemaCount).toHaveText('2 / 3')
    await expect(node('warehouse', 'dashboards')).toHaveCount(0)
    await expect(scope).toContainText('warehouse / public')
    await reportCustomers.focus()
    await key('Alt+F7')
    await expect(dependents).toHaveCount(2)
    await expect(d).not.toContainText('dashboards')
    await key('Escape')
    await count.click()
    await d.locator('.pg-checks').getByLabel('archived').uncheck()
    await d.getByText('应用', { exact: true }).click()
    await source.click({ button: 'right' })
    await menu('断开连接').click()
    await expect(current).toHaveCount(0)
    await expect.poll(sessions).toBe('0')
    await expect(page.locator('.connection-node')).toHaveCount(2)
    await source.click()
    await expect(count).toHaveText('3 / 4')
    await expect(db('archived')).toHaveCount(0)
    await search.fill('archived')
    await expect(db('archived')).toHaveCount(0)
    await search.fill('')
    await expect.poll(sessions).toBe('1')
    await db('warehouse').locator('.pg-database .pg-expand').click()
    await expect(schemaCount).toHaveText('2 / 3')
    await expect(node('warehouse', 'dashboards')).toHaveCount(0)
    await expect(db('warehouse').locator('.pg-schema')).toHaveCount(2)
    stage('PostgreSQL · 快速展开七个数据库、权限撤销与恢复、保留目录筛选')
    const refreshDb = async (name) => {
      await db(name).locator('.pg-database').click({ button: 'right' })
      await menu('刷新结构').click()
      await expect(db(name).locator('.pg-database .pg-expand')).toHaveAttribute('aria-busy', 'false')
    }
    const rapid = Array.from({ length: 7 }, (_, i) => 'rapid_' + i)
    sql(rapid.map((name) => 'CREATE DATABASE ' + name + ';').join('\n'))
    await refreshDb('postgres')
    await expect(count).toHaveText('3 / 11')
    await count.click()
    await d.getByText('全选', { exact: true }).click()
    await d.getByText('应用', { exact: true }).click()
    await expect(count).toHaveText('11 / 11')
    const previousTarget = await scope.textContent()
    const editorScope = await scope.locator('span.truncate').innerText()
    const expanders = current.locator('.pg-database .pg-expand[aria-label^="rapid_"]')
    await expect(expanders).toHaveCount(rapid.length)
    await expanders.evaluateAll((buttons) => buttons.forEach((button) => button.click()))
    for (const name of rapid)
      await expect(node(name, 'public').locator('.pg-empty')).toBeVisible({ timeout: 15000 })
    await expect(current.locator('.pg-retry')).toHaveCount(0)
    await expect.poll(sessions).toBe('5')
    await expect(scope).toHaveText(previousTarget)
    sql('REVOKE CONNECT ON DATABASE rapid_1 FROM PUBLIC;')
    await refreshDb('postgres')
    await expect(count).toHaveText('10 / 10')
    await expect(db('rapid_1')).toHaveCount(0)
    sql(`\\connect warehouse
       REVOKE USAGE ON SCHEMA public FROM PUBLIC;`)
    await refreshDb('warehouse')
    await expect(schemaCount).toHaveText('1 / 2')
    await expect(pub).toHaveCount(0)
    await expect(reports).toHaveCount(1)
    sql(`GRANT CONNECT ON DATABASE rapid_1 TO analyst;
       \\connect warehouse
       GRANT USAGE ON SCHEMA public TO analyst;`)
    await refreshDb('warehouse')
    await expect(count).toHaveText('11 / 11')
    await expect(schemaCount).toHaveText('2 / 3')
    await expect(pub).toHaveCount(1)
    await expect(node('warehouse', 'dashboards')).toHaveCount(0)
    await schemaCount.click()
    await d.locator('.pg-checks').getByLabel('reports').uncheck()
    await d.getByText('应用', { exact: true }).click()
    await expect(schemaCount).toHaveText('1 / 3')
    sql(`\\connect warehouse
       REVOKE USAGE ON SCHEMA public FROM analyst;`)
    await refreshDb('warehouse')
    await expect(schemaCount).toHaveText('0 / 2')
    await expect(db('warehouse').locator('.pg-empty')).toContainText('已选架构暂不可用')
    await expect(reports).toHaveCount(0)
    sql(`\\connect warehouse
       GRANT USAGE ON SCHEMA public TO analyst;`)
    await refreshDb('warehouse')
    await expect(schemaCount).toHaveText('1 / 3')
    await expect(pub).toHaveCount(1)
    await expect(scope).toHaveText(previousTarget)
    stage('PostgreSQL · 对象搜索遵守架构过滤，权限变化可见，按名称定位到字段')
    // Visibility was restored, but the client discarded the old catalog when
    // the grant was revoked. Quick filtering only scans explicitly loaded names.
    await pub.locator('.pg-schema .pg-expand').click()
    await expect(pub.locator('.tree-object').filter({ hasText: 'customers' })).toHaveCount(1)
    await search.fill('reports')
    await expect(reports).toHaveCount(0)
    await search.fill('customers')
    await expect(pub).toHaveCount(1)
    await expect(reports).toHaveCount(0)
    await search.fill('')
    await key('ControlOrMeta+Shift+o')
    const searchScope = d.getByLabel('搜索范围')
    const currentOption = searchScope.locator('option[value=current]')
    await expect(currentOption).toContainText('postgres / public')
    await key('Escape')
    await db('accounts').locator('.pg-database').click({ button: 'right' })
    await menu('在此数据库中搜索').click()
    await expect(searchScope).toHaveValue('db:accounts')
    await d.getByLabel('对象名称').fill('customers')
    await d.getByLabel('对象名称').press('Enter')
    await expect(d.locator('.object-hit small')).toHaveText('accounts / public')
    await key('Escape')
    await pub.locator('.pg-schema').click({ button: 'right' })
    await menu('在此架构中搜索').click()
    await expect(searchScope).toHaveValue('current')
    await expect(currentOption).toContainText('warehouse / public')
    await key('Escape')
    await pub.locator('.pg-schema .pg-expand').focus()
    await key('ControlOrMeta+Shift+o')
    await expect(currentOption).toContainText('warehouse / public')
    await key('Escape')
    await expect(scope).toHaveText(previousTarget)
    await page.locator('.cm-content').click()
    await key('ControlOrMeta+Shift+o')
    await expect(currentOption).toContainText(editorScope)
    await d.getByLabel('对象名称').fill('CuStoMeRs')
    await d.getByLabel('精确匹配').check()
    sql('REVOKE CONNECT ON DATABASE rapid_1 FROM PUBLIC, analyst;')
    await d.getByRole('button', { name: '搜索', exact: true }).click()
    await expect(d.locator('.object-summary')).toContainText('已搜索 10/11 个库', { timeout: 20000 })
    await expect(d.locator('.object-hit')).toHaveCount(2)
    await expect(d.locator('.object-hit').filter({ hasText: 'reports' })).toHaveCount(0)
    await d.locator('.object-errors summary').click()
    await expect(d.locator('.object-errors')).toContainText('rapid_1')
    await expect(scope).toHaveText(previousTarget)
    sql('GRANT CONNECT ON DATABASE rapid_1 TO analyst;')
    stage('PostgreSQL · 同名字段跨库翻页、停止后重新搜索、隐藏架构不泄漏')
    const fields = Array.from({ length: 63 }, (_, i) => 'part_' + String(i).padStart(2, '0') + ' int')
    for (const database of ['warehouse', 'accounts']) {
      sql(`\\connect ${database}
        CREATE TABLE public.lookup (${fields.join(', ')});
        GRANT SELECT ON public.lookup TO analyst;`)
    }
    sql(`\\connect warehouse
      CREATE TABLE reports.lookup (part_hidden int);
      GRANT SELECT ON reports.lookup TO analyst;`)
    const owner = d.getByLabel('所属表或视图')
    const matches = d.locator('.object-hit')
    await d.getByLabel('精确匹配').uncheck()
    await d.getByLabel('对象类型').selectOption('column')
    await owner.fill('lookup')
    await d.getByLabel('对象名称').fill('part_')
    await d.getByLabel('对象名称').press('Enter')
    await d.getByRole('button', { name: '停止', exact: true }).click()
    await expect(d.locator('.object-summary')).toContainText('已停止')
    await d.getByLabel('对象名称').press('Enter')
    const nextPage = d.getByRole('button', { name: '下一页', exact: true })
    await expect(nextPage).toBeEnabled({ timeout: 20000 })
    await expect(matches).toHaveCount(100)
    const seen = await matches.evaluateAll((rows) => rows.map((row) => row.title))
    await nextPage.click()
    await expect(d.getByRole('button', { name: '上一页', exact: true })).toBeEnabled({ timeout: 20000 })
    await expect(matches).toHaveCount(26)
    seen.push(...(await matches.evaluateAll((rows) => rows.map((row) => row.title))))
    assert.equal(new Set(seen).size, 126)
    for (const database of ['warehouse', 'accounts'])
      assert.equal(seen.filter((name) => name.startsWith(database + ' / public')).length, 63)
    assert.ok(!seen.some((name) => name.includes('part_hidden')))
    await expect(scope).toHaveText(previousTarget)
    await d.getByLabel('搜索范围').selectOption('current')
    await d.getByLabel('对象名称').press('Enter')
    await expect(matches).toHaveCount(63)
    await expect(matches.first().locator('small')).toHaveText(editorScope)
    await owner.fill('')
    await d.getByLabel('精确匹配').check()
    await d.getByLabel('搜索范围').selectOption('db:warehouse')
    await d.getByLabel('对象类型').selectOption('column')
    await d.getByLabel('对象名称').fill('ID')
    await d.getByRole('button', { name: '搜索', exact: true }).click()
    await expect(d.locator('.object-hit')).toHaveCount(2)
    await expect(d.locator('.object-hit').filter({ hasText: 'fresh.id' })).toHaveCount(1)
    await snap('pg-object-search')
    await d.locator('.object-hit').filter({ hasText: 'customers.id' }).click()
    await expect(page.locator('.table-pane .source-schema')).toContainText('warehouse / public')
    await expect(page.locator('.meta-table .found-column b')).toHaveText('id')
    await page.getByLabel('筛选列名、类型或备注').fill('公开编号')
    await expect(page.locator('.meta-table .found-column mark')).toHaveText('公开编号')
    await title('在数据中定位 · id').click()
    await expect(page.locator('.table-pane .cell.selected')).toHaveText('72')
    await expect(page.locator('.table-pane .source-schema')).toContainText('warehouse / public')
    await key('F12')
    await expect(page.locator('.meta-table .found-column b')).toHaveText('id')
    if (page.url().startsWith('http')) {
      stage('PostgreSQL · 第二页面修改默认库后拦截旧页面执行，保留旧页面的 SQL')
      const [other] = await Promise.all([
        page.waitForEvent('popup'),
        page.evaluate(() => {
          window.open(location.href, '_blank')
        }),
      ])
      other.setDefaultTimeout(7200)
      try {
        const secondary = other.locator('.connection-node').filter({ hasText: 'postgres' })
        await secondary.click({ button: 'right' })
        await other.locator('.pop-menu button').filter({ hasText: '新建查询' }).click()
        const editor = other.locator('.cm-content')
        const query = 'SELECT current_database() AS old_location'
        await editor.click()
        await other.keyboard.insertText(query)
        await other.keyboard.press('ControlOrMeta+Enter')
        await expect(other.locator('.grid-row .cell').first()).toHaveText('postgres')
        await page.bringToFront()
        await source.click({ button: 'right' })
        await menu('编辑连接').click()
        await d.locator('input[list=databases]').fill('accounts')
        await btn('保存并连接').click()
        await expect(scope).toContainText('accounts / public')
        await expect(count).toHaveText('11 / 11')
        await other.bringToFront()
        await editor.click()
        await other.keyboard.press('ControlOrMeta+Enter')
        await expect(other.locator('body')).toContainText('此数据源已在其他页面更改或移除')
        await expect(other.locator('.grid-row')).toHaveCount(0)
        await expect(editor).toHaveText(query)
      } finally {
        await other.close()
        await page.bringToFront()
      }
    }
    await source.click({ button: 'right' })
    await menu('断开连接').click()
    await expect.poll(sessions).toBe('0')
    stage('PostgreSQL · 连接移除后，脚本与历史记录需明确选择才能打开为草稿')
    await source.click({ button: 'right' })
    await menu('移除连接').click()
    await btn('移除').click()
    await expect(source).toHaveCount(0)
    const tabs = page.locator('.tab')
    const before = await tabs.count()
    await btn('查询历史').click()
    await page.locator('.log-card').filter({ hasText: 'warehouse / public' }).first().click()
    await expect(d).toContainText('原数据源已移除')
    await expect(d).toContainText('Sail Demo')
    await d.getByText('取消', { exact: true }).click()
    await expect(tabs).toHaveCount(before)
    await btn('脚本库').click()
    await page.locator('.script-item').filter({ hasText: savedScript }).click()
    await expect(d).toContainText('原数据源已移除')
    await btn('打开为草稿').click()
    await expect(tabs).toHaveCount(before + 1)
    await expect(page.locator('.cm-content')).toContainText(query)
    await expect(page.locator('.grid-row')).toHaveCount(0)
    await expect.poll(sessions).toBe('0')
  })
}
