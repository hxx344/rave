# RAVE Spread Monitor MVP

Aster × Bybit 的 RAVE 合约 24h 开/关仓价差监控原型。

当前版本已改为更适合 Linux VPS 的运行方式：
- 优先使用 Node 直连 WebSocket / HTTPS
- Node 直连失败时，自动降级为 `curl` 拉取 REST 数据
- 支持通过 `.env` 配置端口、标的、采样频率等参数

## 当前能力

- 接入 Aster `RAVEUSDT` 一档盘口 WebSocket
- 接入 Bybit `RAVEUSDT` ticker WebSocket
- 每秒采样一次并写入本地 `jsonl`
- 计算：
  - 开仓价差 = `Bybit bid1 - Aster ask1`
  - 关仓价差 = `Aster bid1 - Bybit ask1`
- 开仓 / 关仓价差默认按百分比展示
- 前端展示最近 24 小时历史双曲线
- 当 WebSocket 断流时自动降级到 REST 拉取最新盘口

## 启动

### 本地运行

1. 安装依赖
2. 复制环境变量模板
3. 启动服务
4. 打开浏览器访问 `http://localhost:3000`

命令如下：

```bash
cp .env.example .env
npm install
npm start
```

开发模式：

```bash
npm run dev
```

浏览器访问：

```text
http://localhost:3000
```

### Windows PowerShell 运行

如果你当前是在 Windows 下，直接执行：

```powershell
Copy-Item .env.example .env
npm install
npm start
```

开发模式：

```powershell
npm run dev
```

### Linux VPS 运行

1. 安装 Node.js 20+
2. 确保系统已安装 `curl`
3. 复制 `.env.example` 为 `.env`
4. 执行 `npm install`
5. 执行 `npm start`
6. 浏览器访问 `http://<你的VPSIP>:3000`

Ubuntu / Debian 示例命令：

```bash
sudo apt update
sudo apt install -y curl
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs

cp .env.example .env
npm install
npm start
```

后台运行建议：

```bash
npm install -g pm2
pm2 start src/server.js --name rave-monitor
pm2 save
pm2 startup
```

如果要对外访问，默认监听地址已改为 `0.0.0.0`。

## 环境变量

主要配置见 [.env.example](.env.example)。

常用项：

- `HOST`：监听地址，VPS 建议保持 `0.0.0.0`
- `PORT`：服务端口，默认 `3000`
- `SYMBOL`：监控标的，默认 `RAVEUSDT`
- `DISPLAY_SYMBOL`：页面显示名称，默认 `RAVE`
- `TRANSPORT_MODE`：`auto` / `node` / `curl`
- `ENABLE_CURL_FALLBACK`：是否允许 `curl` 作为 REST 兜底
- `NODE_FETCH_TIMEOUT_MS`：Node 直连超时
- `CURL_FETCH_TIMEOUT_MS`：`curl` 兜底超时

强制只用 Node 直连：

```bash
TRANSPORT_MODE=node
ENABLE_CURL_FALLBACK=false
```

强制只用 curl 兜底：

```bash
TRANSPORT_MODE=curl
ENABLE_CURL_FALLBACK=true
```

## Linux VPS 建议

- 若 Node 能直连交易所，页面会显示 `运行中`
- 若 Node 不能直连但 `curl` 可用，页面会显示 `运行中（REST 兜底）`
- 若两者都失败，则页面会显示 `降级中` 或 `无数据`

建议在 VPS 上额外配置：

- `pm2` 或 `systemd` 进行进程守护
- Nginx 进行反向代理
- 防火墙开放对应端口

## 常用命令

安装依赖：

```bash
npm install
```

启动服务：

```bash
npm start
```

开发模式启动：

```bash
npm run dev
```

查看健康状态：

```bash
curl http://localhost:3000/api/health
```

查看最新数据：

```bash
curl http://localhost:3000/api/latest
```

查看 24h 历史数据：

```bash
curl "http://localhost:3000/api/history?rangeHours=24&stepSeconds=5"
```

## Windows 排查命令

查看 3000 端口占用：

```powershell
Get-NetTCPConnection -LocalPort 3000 -State Listen
```

杀掉占用 3000 端口的进程：

```powershell
Get-NetTCPConnection -LocalPort 3000 -State Listen |
  Select-Object -ExpandProperty OwningProcess -Unique |
  ForEach-Object { Stop-Process -Id $_ -Force }
```

查看本地健康接口：

```powershell
Invoke-RestMethod http://localhost:3000/api/health | ConvertTo-Json -Depth 6
```

查看本地最新样本：

```powershell
Invoke-RestMethod http://localhost:3000/api/latest | ConvertTo-Json -Depth 6
```

## PM2 常用命令

启动：

```bash
pm2 start src/server.js --name rave-monitor
```

查看状态：

```bash
pm2 status
```

查看日志：

```bash
pm2 logs rave-monitor
```

重启：

```bash
pm2 restart rave-monitor
```

停止：

```bash
pm2 stop rave-monitor
```

## 接口

- `GET /api/config`
- `GET /api/latest`
- `GET /api/history?rangeHours=24&stepSeconds=5`
- `GET /api/health`
