-- AI投研助手 · WorkBuddy Cloud / PostgreSQL 表结构
-- 在你的 WorkBuddy Cloud 应用 SQL 编辑器中执行一次即可。
-- 所有业务表均启用 RLS，仅允许当前登录用户访问自己的数据。

CREATE TABLE IF NOT EXISTS watchlist (
  id BIGSERIAL PRIMARY KEY,
  owner_id TEXT DEFAULT auth.uid()::text NOT NULL,
  code TEXT NOT NULL,
  name TEXT,
  market TEXT,
  alert_pct REAL,
  alert_volume_ratio REAL,
  cost_price REAL,
  stop_price REAL,
  target_price REAL,
  note TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (owner_id, code)
);

CREATE TABLE IF NOT EXISTS trades (
  id BIGSERIAL PRIMARY KEY,
  owner_id TEXT DEFAULT auth.uid()::text NOT NULL,
  code TEXT NOT NULL,
  name TEXT,
  side TEXT,
  price REAL,
  quantity INTEGER,
  fee REAL,
  trade_time TIMESTAMPTZ,
  realized_pnl REAL,
  note TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS user_settings (
  id BIGSERIAL PRIMARY KEY,
  owner_id TEXT DEFAULT auth.uid()::text NOT NULL,
  key TEXT NOT NULL,
  value JSONB DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (owner_id, key)
);

CREATE TABLE IF NOT EXISTS daily_quotes (
  id BIGSERIAL PRIMARY KEY,
  owner_id TEXT DEFAULT auth.uid()::text NOT NULL,
  code TEXT NOT NULL,
  trade_date TEXT NOT NULL,
  open REAL,
  high REAL,
  low REAL,
  close REAL,
  volume REAL,
  amount REAL,
  pct REAL,
  amplitude REAL,
  turnover REAL,
  main_net REAL,
  super_large_net REAL,
  large_net REAL,
  medium_net REAL,
  small_net REAL,
  UNIQUE (owner_id, code, trade_date)
);

CREATE TABLE IF NOT EXISTS news_sentiment (
  id BIGSERIAL PRIMARY KEY,
  owner_id TEXT DEFAULT auth.uid()::text NOT NULL,
  code TEXT,
  title TEXT,
  url TEXT,
  source TEXT,
  published_at TIMESTAMPTZ,
  sentiment_score REAL,
  impact_level TEXT,
  duration_days REAL,
  rationale TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ai_reports (
  id BIGSERIAL PRIMARY KEY,
  owner_id TEXT DEFAULT auth.uid()::text NOT NULL,
  code TEXT NOT NULL,
  kind TEXT NOT NULL,
  report_date TEXT NOT NULL,
  content TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (owner_id, code, kind, report_date)
);

CREATE TABLE IF NOT EXISTS intraday_points (
  id BIGSERIAL PRIMARY KEY,
  owner_id TEXT DEFAULT auth.uid()::text NOT NULL,
  code TEXT NOT NULL,
  trade_date TEXT NOT NULL,
  hhmm TEXT NOT NULL,
  price REAL,
  volume REAL,
  amount REAL,
  pct REAL,
  UNIQUE (owner_id, code, trade_date, hhmm)
);

CREATE TABLE IF NOT EXISTS intraday_events (
  id BIGSERIAL PRIMARY KEY,
  owner_id TEXT DEFAULT auth.uid()::text NOT NULL,
  code TEXT NOT NULL,
  trade_date TEXT NOT NULL,
  hhmm TEXT NOT NULL,
  kind TEXT NOT NULL,
  price REAL,
  pct REAL,
  note TEXT,
  source TEXT,
  UNIQUE (owner_id, code, trade_date, source, kind, hhmm)
);

CREATE TABLE IF NOT EXISTS lhb_records (
  id BIGSERIAL PRIMARY KEY,
  owner_id TEXT DEFAULT auth.uid()::text NOT NULL,
  code TEXT NOT NULL,
  trade_date TEXT NOT NULL,
  trade_id BIGINT NOT NULL,
  reason TEXT,
  close REAL,
  change_pct REAL,
  buy_amt REAL,
  sell_amt REAL,
  net_amt REAL,
  turnover REAL,
  deal_ratio REAL,
  turnover_rate REAL,
  d1_pct REAL,
  d2_pct REAL,
  d5_pct REAL,
  d10_pct REAL,
  UNIQUE (owner_id, code, trade_date, trade_id)
);

CREATE TABLE IF NOT EXISTS lhb_seats (
  id BIGSERIAL PRIMARY KEY,
  owner_id TEXT DEFAULT auth.uid()::text NOT NULL,
  code TEXT NOT NULL,
  trade_date TEXT NOT NULL,
  trade_id BIGINT NOT NULL,
  side TEXT NOT NULL,
  rank INTEGER NOT NULL,
  dept TEXT,
  dept_code TEXT,
  buy REAL,
  sell REAL,
  net REAL,
  stat_days REAL,
  tag TEXT,
  alias TEXT,
  note TEXT,
  UNIQUE (owner_id, code, trade_date, trade_id, side, rank)
);

-- 统一启用 RLS：用户只能读写自己的数据
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'watchlist', 'trades', 'user_settings', 'daily_quotes', 'news_sentiment',
    'ai_reports', 'intraday_points', 'intraday_events', 'lhb_records', 'lhb_seats'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS owner_all ON %I', t);
    EXECUTE format(
      'CREATE POLICY owner_all ON %I FOR ALL USING (auth.uid()::text = owner_id) WITH CHECK (auth.uid()::text = owner_id)',
      t
    );
  END LOOP;
END $$;

-- 常用查询索引
CREATE INDEX IF NOT EXISTS idx_daily_quotes_code_date ON daily_quotes (owner_id, code, trade_date);
CREATE INDEX IF NOT EXISTS idx_intraday_points_code_date ON intraday_points (owner_id, code, trade_date);
CREATE INDEX IF NOT EXISTS idx_intraday_events_code_date ON intraday_events (owner_id, code, trade_date);
CREATE INDEX IF NOT EXISTS idx_ai_reports_code_kind_date ON ai_reports (owner_id, code, kind, report_date);
CREATE INDEX IF NOT EXISTS idx_lhb_records_code_date ON lhb_records (owner_id, code, trade_date);
CREATE INDEX IF NOT EXISTS idx_lhb_seats_code_date ON lhb_seats (owner_id, code, trade_date);
