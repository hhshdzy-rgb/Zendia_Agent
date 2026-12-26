<p align="center">
  <img src="./docs/logo.svg" alt="Zendia logo — 橘色 Z" width="80" height="80">
</p>

# Zendia

> 中文 · [English](./README.md)

<p align="center">
  <img src="./docs/screenshots/player.png" alt="Zendia 播放器界面 — 深夜暗色主题,LED 大时钟、ON AIR 信号灯、白色 Now Playing 卡片、聊天式 DJ 时间线" width="320">
</p>

私人 AI 电台:读懂你的听歌习惯,规划声音段落,像一个 DJ 一样在歌曲之间开口说话。

## 架构

Zendia 拆成两个 app:

- **`server/`** — Node.js 中枢:Express API + WebSocket 流 + SQLite 状态 + Claude
  子进程适配器 + 网易云音乐查询 + Fish Audio TTS 缓存。音乐和 DJ 语音也由它在
  本机播放。
- **`web/`** — Vite + React PWA,当遥控器用:正在播放、实时消息时间线、
  播放 / 跳歌 / 音量 / 红心、聊天。

运行时数据流:

```text
用户语料 / 环境 / 历史 → Claude DJ 契约 → { say, play[], reason, segue }
  → 持久化消息
  → Fish 合成 DJ 声音
  → 用 ncm-cli 在网易云搜歌
  → 本机播放音乐(ncm-cli + mpv)和 DJ 语音(mpv)
  → WebSocket 把 message / song 事件推给 PWA
```


## 音乐环境

Zendia 用网易云官方命令行工具放歌,需要先装好:

1. [mpv](https://mpv.io),并在 `PATH` 里
   (`winget install shinchiro.mpv` 或 `brew install mpv`)
2. `npm install -g @music163/ncm-cli`
3. 在网易云开放平台拿到 AppID 和私钥,运行 `ncm-cli configure` 填入,
   再运行 `ncm-cli login` 扫码登录

用 `cd server && npm run ncm:smoke` 验证。想让 DJ 参考你的红心歌单,运行
`npm run ncm:likes`。

## 开发模式(两个终端)

```bash
cd server
npm install
npm run dev
```

```bash
cd web
npm install
npm run dev
```

默认端口:

- Server: `http://localhost:8910`
- Web: `http://localhost:5173`
- WebSocket: `/stream`
- 当前快照: `/api/now`

如果 `8910` 被别的项目占了,用 `PORT=xxxx npm run dev` 改端口,
同时保持 Vite proxy(`web/vite.config.ts` 的 `ZENDIA_SERVER_PORT`)对齐。

## 生产运行(单进程)

一个 Node 进程同时服务 PWA + API + WebSocket。只监听 `127.0.0.1`:网页控制的是
这台电脑的音箱,所以别的设备访问不了。

```bash
npm run install:all
cp server/.env.example server/.env   # 然后填语音密钥(见下面的表)
npm run build                        # build PWA → web/dist
npm start                            # 浏览器打开 http://localhost:8910
```

打开网页会按你的口味、时间和天气推荐三首歌(即使什么都不点,也会调一次模型、
搜几次歌)。点哪首只放哪首(按播放键等于选第一首),另外两首不保留;直接打字点歌,
三首都不保留。开始放歌前刷新页面还是这三首。选了歌电台才开始出声。关掉网页音乐继续放,停掉服务音乐也停。更新代码后运行
`npm run install:all` 和 `npm run build`,再重启服务。

### 点歌

直接打字点歌。说了歌手,就放这位歌手的版本(没要现场版时优先录音室版);
只说歌名,放原版。DJ 会先搜到能放的歌再开口。想要的版本放不了时不会自动替换:
当前的歌照旧,聊天里弹出一张卡片,列最多三首能放的歌(同一首歌的其他版本优先,
不够用同一歌手的歌补),另有一个输入框可以自己写;选中的马上放。卡片用
[A2UI](https://a2ui.org) 描述,页面用 `@a2ui/react` 画。页面上的提示带错误码:

| 错误码 | 含义 |
|---|---|
| 600 | 该曲无版权/无法播放 |
| 601 | 网络错误(连不上模型,或搜歌失败) |

Zendia 运行时如果在别处用 `ncm-cli` 放歌,两边会互相抢播放。

## 换 LLM 后端(国内用户必看)

DJ 大脑是可插拔的,默认走本机的 `claude` CLI。如果你装不了 / 用不了
Claude Code,可以切到任意 OpenAI 兼容的 API,把 DeepSeek / 通义千问 /
Kimi / 本地 Ollama 当 DJ 大脑用。

在 `server/.env` 里设:

```bash
ZENDIA_LLM=openai
OPENAI_BASE_URL=https://api.deepseek.com/v1   # DeepSeek 示例
OPENAI_API_KEY=sk-...
OPENAI_MODEL=deepseek-chat
```

常见 base URL + model:

| 服务 | `OPENAI_BASE_URL` | `OPENAI_MODEL` |
|---|---|---|
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` |
| 通义千问 (Qwen) | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` |
| Moonshot (Kimi) | `https://api.moonshot.cn/v1` | `moonshot-v1-8k` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |

切完跑 `cd server && npm run llm:smoke`,看到 `[llm smoke] text:` 后面有
JSON 输出就说明这条链路通了。

## 天气

DJ context 里会带一行实时天气,让 Claude 偶尔聊一下窗外
("下了一下午雨,这首慢歌正合适")。用的是
[Open-Meteo](https://open-meteo.com) — **不用 API key、免费、国内能直连**。
每个进程缓存 10 分钟,不会每首歌都打。

**经纬度从哪儿来**(按优先级):

1. 页面上选过的城市(点天气那一行搜索,存在本机)→ 用这个
2. `WEATHER_LAT` + `WEATHER_LON` 显式设了 → 用这个
3. 都没有 → 按公网 IP 自动定位(`ipapi.co`),城市级精度,无配置
4. 都失败 → 跳过

也就是说**默认零配置**就能跑。只在两种情况下需要手动设:
- VPN 出口在错误城市
- 想固定某个地点(比如老家、办公室)

```bash
WEATHER_LAT=39.91
WEATHER_LON=116.40
WEATHER_PLACE=Beijing   # 可选 prompt 文案,不设就用 IP 查到的城市
```

验证:

```bash
cd server && npm run weather:smoke
```

## 环境变量

复制 `server/.env.example` 到 `server/.env`,填本地 secrets。
**`.env` 默认 gitignore,绝对不要 commit、也不要分享 / 截图。**

| 变量 | 必填 | 说明 |
|---|---|---|
| `ZENDIA_LLM` | 可选 | DJ 大脑后端。`claude-cli`(默认)或 `openai` |
| `OPENAI_BASE_URL` | `openai` 时必填 | OpenAI 兼容 endpoint(见上表) |
| `OPENAI_API_KEY` | `openai` 时必填 | 对应平台的 API key |
| `OPENAI_MODEL` | `openai` 时必填 | 对应平台的模型名 |
| `WEATHER_LAT` / `WEATHER_LON` | 可选 | Open-Meteo 经纬度,设了 DJ 就知道天气 |
| `WEATHER_PLACE` | 可选 | 天气前缀文案,如 `Beijing`(只入 prompt) |
| `ZENDIA_WEB_SEARCH` | 可选 | 写开场白前联网查资料:`1` 开 / `0` 关。默认只在接 DeepSeek 官方地址时开 |
| `NCM_CLI_PATH` | 可选 | 找不到 ncm-cli 时,指向它的 `dist/index.js` |
| `ZENDIA_MPV` | 可选 | DJ 语音用的 mpv 路径 |
| `VOLC_TTS_API_KEY` | 二选一 | 火山豆包语音合成 3.0 的 API Key,填了就用火山 |
| `VOLC_TTS_VOICE` | 可选 | 3.0 音色 id(要能说中文),中文音色,默认 `multi_female_liuchangnv_v3_uranus_bigtts`(流畅女声,按“像朋友聊天”的语气说) |
| `VOLC_TTS_VOICE_EN` | 可选 | 英文音色,默认 `multi_female_lisa_v3_uranus_bigtts`(Lisa) |
| `FISH_API_KEY` | 二选一 | Fish Audio API key,没填火山时用它 |
| `FISH_VOICE_ID` | 可选 | DJ 用的中文 voice id |
| `FISH_MODEL` | 可选 | voice 对应的模型(如 `s2-pro`),默认 `speech-1.6` |

### Fish voice 怎么拿

1. 去 https://fish.audio,注册登录
2. Voice Library 找一个喜欢的;voice 详情页 URL 长这样:
   `https://fish.audio/m/<32位 uuid>/...?version=<模型>`
3. **modelId** 那段是 voice id,**version** 是模型 id,两个一起填

## DJ 语言

DJ 可以说中文(普通话,默认)或英文,用播放栏的“中/EN”按钮切换,选择会记住。
台词、聊天回复和音色一起换,不跟着你打字的语言变;界面文字不变。
从下一首歌起用新语言:正在说的那句说完,这首歌不补播报、也不再主动插话。

换歌时的开场白(中文约 150 字,英文约 90 个单词)讲歌手、作品、专辑和创作背景。用 DeepSeek 时会先联网搜索
(DeepSeek 服务端执行,查不限定网站,所以不保证都来自官方来源);查不到的事不讲。

## 故障排查速查

| 现象 | 多半是 |
|---|---|
| `EADDRINUSE :::8910` | 上次的 server 没退干净。`Get-NetTCPConnection -LocalPort 8910 -State Listen | % { Stop-Process -Id $_.OwningProcess -Force }`(Windows)/ `lsof -ti:8910 | xargs kill -9`(Mac) |
| `command line is too long` | 历史消息太长撑爆了 systemPrompt。已经做了 stdin 兜底,如果还撞:`rm server/state.db*` 重置 |
| `[live] could not resolve any of: [...]` | 模型给的搜索词都没搜到能播的歌,30 秒后会再试 |
| 网页提示“歌曲没有开始播放” | 先在终端运行 `npm run ncm:smoke`;确认 `mpv --version` 有输出,改过 PATH 要重开终端 |
| 浏览器 `Cannot GET /` | 你打到了 server 的端口(8910),前端 dev 时在 5173 |
| Vite 启动卡 5173 占用 | Vite 自动跳 5174 / 5175,看启动日志最后一行真实端口 |
