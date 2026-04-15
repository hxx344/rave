# RAVE Spread Monitor VPS 部署改造清单

## 1. 结论

当前项目已经可以作为 MVP 在 VPS 上运行，但如果要稳定部署，建议至少补齐以下改造：

### 必改
1. 去掉对 Windows PowerShell 兜底的依赖
2. 在 VPS 上优先恢复 Node 直连 WebSocket / HTTPS
3. 把运行参数改为环境变量配置
4. 增加进程守护与开机自启
5. 增加反向代理与域名访问

### 强烈建议
1. 本地 `jsonl` 存储改为 SQLite 或 PostgreSQL
2. 增加日志落盘
3. 增加健康检查与重连监控
4. 增加代理支持

---

## 2. 当前代码在 VPS 上的实际情况

当前项目的核心逻辑：
- Node.js 服务端采集行情
- 前端静态页面展示图表
- 本地 `data/rave_spread_samples.jsonl` 存储 24h 样本
- Windows 环境下，Node 无法直连时，自动走 PowerShell REST 兜底

这意味着：
- **Windows 本机**：当前可运行
- **Linux VPS**：大概率不能依赖 PowerShell 兜底

因此 VPS 上最关键的是：
- 让 Node.js 直接连通交易所
- 或给 Node.js 配置代理

---

## 3. 部署到 VPS 时必须关注的点

## 3.1 移除对 PowerShell 兜底的依赖

当前 PowerShell 兜底只适用于 Windows。

如果部署在 Linux VPS：
- `powershell.exe` 不存在
- 服务会退回 `Node fetch + WebSocket`

所以部署前要确认：
- VPS 能否直接访问
  - `https://api.bybit.com`
  - `https://www.asterdex.com`
  - `wss://stream.bybit.com/v5/public/linear`
  - `wss://fstream5.asterdex.com/plain/ws/raveusdt@bookTicker`

### 建议
VPS 正式环境以 **Node 直连** 为主，不依赖 PowerShell。

---

## 3.2 增加环境变量配置

现在代码里有一些配置是硬编码的，部署到 VPS 时建议全部外置。

建议改成环境变量的配置项：
- `PORT`
- `SYMBOL`
- `DISPLAY_SYMBOL`
- `SAMPLE_INTERVAL_MS`
- `STALE_THRESHOLD_MS`
- `HISTORY_WINDOW_HOURS`
- `NODE_FETCH_TIMEOUT_MS`
- `ASTER_BOOK_TICKER_WS`
- `ASTER_REST_BOOK_TICKER`
- `BYBIT_PUBLIC_WS`
- `BYBIT_REST_TICKER`
- `HTTP_PROXY`
- `HTTPS_PROXY`

### 原因
这样后续你切换：
- 标的
- VPS
- 网络代理
- 采样频率
- 测试/生产环境

都不需要改代码。

---

## 3.3 增加代理支持

很多 VPS、机房线路、境外接口访问环境并不稳定。

建议服务端支持：
- HTTP/HTTPS 代理
- WebSocket 代理

### 为什么必须考虑
因为你现在本机已经出现：
- PowerShell 可访问
- Node 不可访问

换到 VPS 后也可能继续出现类似问题。

### 推荐做法
- 为 Node `fetch` 增加代理 Agent
- 为 `ws` 增加代理 Agent
- 通过环境变量控制是否启用代理

---

## 3.4 存储从 `jsonl` 升级到数据库

当前 `jsonl` 存储适合 MVP，但 VPS 长期运行时存在问题：
- 文件持续增长
- 并发读写能力一般
- 不便于多条件查询
- 不便于未来扩展多标的

### 推荐顺序
1. SQLite
   - 单机部署简单
   - 维护成本低
   - 适合 MVP 正式运行
2. PostgreSQL
   - 如果后面要多标的、多用户、更多分析接口

### 最少建议
即使先不上 PostgreSQL，也建议至少切 SQLite。

---

## 3.5 增加进程守护

VPS 上不要直接 `npm start` 挂着跑。

建议使用：
- `pm2`
- 或 `systemd`

### 需要实现的效果
- 崩溃自动拉起
- 开机自动启动
- 支持日志查看
- 支持平滑重启

---

## 3.6 增加反向代理

建议在 VPS 上通过 Nginx 暴露服务，而不是直接裸露 Node 端口。

### 推荐结构
- Nginx：80/443
- Node 服务：3000 本地监听

### 好处
- HTTPS 证书管理方便
- 域名访问方便
- 日志更清晰
- 可做访问控制

---

## 3.7 增加健康检查

当前虽然有：
- `/api/health`

但部署到 VPS 后建议把它变成真正可运维的健康探针。

建议增加以下信息：
- 最近一次 Aster 成功更新时间
- 最近一次 Bybit 成功更新时间
- 当前是否是 WS 模式
- 当前是否是 REST 降级模式
- 最近错误次数
- 最近重连次数

这样才能快速判断：
- 是网络问题
- 是交易所接口问题
- 是程序自身问题

---

## 3.8 增加日志与告警

VPS 长期运行必须要有日志。

建议增加：
- 启动日志
- WebSocket 连接日志
- REST 降级日志
- 重连日志
- 错误日志

后续可增加简单告警：
- 某交易所连续 60 秒无数据
- 两边都 stale
- 持续处于 REST 降级模式

---

## 4. 对当前项目的改造优先级

## 第一优先级：部署前必须改

1. 配置环境变量
2. 确认 VPS 可直连交易所
3. 增加代理支持
4. 配置 `pm2` 或 `systemd`
5. 配置 Nginx

## 第二优先级：上线后一周内建议补齐

1. `jsonl` 改 SQLite
2. 增强健康检查接口
3. 增加日志落盘
4. 增加重连统计

## 第三优先级：正式运营前建议补齐

1. 多标的支持
2. 手续费修正
3. 原始价差/百分比切换
4. 数据归档与清理策略
5. 告警系统

---

## 5. 最小可部署方案

如果你要尽快上 VPS，最低可接受方案是：

1. Linux VPS 安装 Node.js 20+
2. 确认 Node 可访问 Aster / Bybit 的 REST 与 WebSocket
3. 保留现有前后端结构
4. 先继续使用本地 `jsonl`
5. 用 `pm2` 守护
6. 用 Nginx 做反代
7. 通过域名访问页面

这套方案能最快上线。

---

## 6. 更稳妥的生产方案

建议结构：
- Node.js 服务
- SQLite 数据库存储
- Nginx 反向代理
- PM2 进程守护
- `.env` 环境变量配置
- 可选代理

这是最适合你当前这个项目阶段的 VPS 方案。

---

## 7. 你下一步最值得做的事

如果你准备上 VPS，建议下一步直接做这 4 项：

1. 把配置改为 `.env`
2. 给 Node 增加代理支持
3. 把存储从 `jsonl` 改为 SQLite
4. 增加 PM2 + Nginx 部署说明

这样项目就从“本地可跑 MVP”升级到“可持续运行的 VPS MVP”。
