<p align="center">
  <img src="./docs/logo.svg" alt="Zendia logo — 橘色 Z" width="80" height="80">
</p>

# Zendia

> 中文 · [English](./README.md)

<p align="center">
  <img src="./docs/screenshots/player.zh.png" alt="Zendia 界面:左边是歌词和播放器,右边是和 DJ 的对话,正在播报的那段话放大显示并带封面" width="800">
</p>

<p align="center"><sub>截图里的歌曲、歌手、歌词和封面都是虚构的演示数据。</sub></p>

私人 AI 电台。一个 DJ 按你的喜欢、当下的时间天气和你以前的反应挑歌,开口介绍, 然后放给你听。

## 能做什么

- **开场三选一** — 打开网页给三首歌,点哪首从哪首开始。
- **开口介绍** — 每首歌开头说一段(歌手、作品、专辑和创作背景),中文或英文,
  播放栏的“中/EN”切换。
- **打字聊天和点歌** — 直接在对话框里说。
- **越听越懂你** — 记下每首歌是什么时段、什么天气放的,你听完了还是马上跳过了,
  挑歌时参考。
- **老歌新歌交替** — 记录里有你喜欢过的歌时,一首重放老歌,一首挑新歌。
- **红心和不喜欢** — ♥ 同步到网易云红心;✕ 立刻换掉,以后不再挑它。
- **歌词、下一首预告、天气** — 页面上直接看,城市可以自己选。

页面上的按钮和提示是中文。

## 先知道的限制

Zendia 通过网易云开放平台的接口放歌,**这个接口能放的歌比网易云官方 App 少**。
有些歌你在 App 里能听、也开了会员,在这里还是放不了。DJ 会跳过放不了的歌。

## 安装

需要:

1. [Node.js](https://nodejs.org)
2. [mpv](https://mpv.io),并在 `PATH` 里
   (`winget install shinchiro.mpv` 或 `brew install mpv`)
3. 网易云官方命令行工具:`npm install -g @music163/ncm-cli`。在网易云开放平台拿到
   AppID 和私钥,运行 `ncm-cli configure` 填入,再运行 `ncm-cli login` 扫码登录
4. 一个大模型:本机的 `claude` 命令行,或任意 OpenAI 兼容的 API(配置见 `server/.env.example`)

然后:

```bash
npm run install:all
cp server/.env.example server/.env   # 按文件里的注释填
npm run build
npm start                            # 浏览器打开 http://localhost:8910
```

可选:`cd server && npm run ncm:likes` 把你的红心歌单同步下来给 DJ 参考。

更新代码后重新运行 `npm run install:all` 和 `npm run build`,再重启服务;
页面还是旧的就刷新两次。

## 使用

服务只监听 `127.0.0.1`:网页控制的是这台电脑的音箱,别的设备访问不了。
音乐和 DJ 的声音都从这台电脑放出来。关掉网页音乐继续放,停掉服务音乐也停。

打开网页会调一次模型、搜几次歌,准备好开场的三首(什么都不点也会)。
只放你选的那首(按播放键等于选第一首);直接打字点歌,三首都不保留。

## 异常

| 错误码 | 含义 |
|---|---|
| 600 | 该曲无版权/无法播放 |
| 601 | 网络错误(连不上模型,或搜歌失败) |


## DJ 怎么挑歌

歌曲由模型挑选。参考:

- DJ 人设(`server/prompts/dj-persona.md`,可以改)
- `server/user/` 里的 `.md` / `.json`:同步下来的红心歌单、你点过红心和不喜欢的歌,
  也可以放自己写的口味说明
- 现在的时间和天气、最近几条对话、最近放过的歌
- 收听记录:和现在时段、天气相近时,哪些歌你听完了、哪些几秒就跳过了

模型给出歌名后,程序到网易云搜索,歌名和歌手对得上、能放、没被标过“不喜欢”、
最近没放过,才会播。没有写死的“下雨放慢歌”这类规则,都从你的记录里看。

记录太少时(某类情况下不到 5 首)会放宽到同一时段,再放宽到全部记录。
“喜欢”指:点了红心、完整听完,或是你自己点的歌;30 秒内跳过算“不想听”。

> 注意:`server/user/` 里只有上面三个自动生成的文件被 git 忽略。自己新建的说明
> 会被 git 跟踪,推送前留意。

## DJ 声音

火山引擎或 Fish Audio 二选一,两个都填时用火山;都不填也能跑,DJ 只出文字。

- **火山**:console.volcengine.com/speech → API Key,填 `VOLC_TTS_API_KEY`。
  默认中文音色是流畅女声,英文是 Lisa。
- **Fish Audio**:在 [fish.audio](https://fish.audio) 的 Voice Library 选一个音色,
  详情页网址形如 `https://fish.audio/m/<id>/...?version=<模型>`,
  `<id>` 填 `FISH_VOICE_ID`,`<模型>` 填 `FISH_MODEL`。

换语言从下一首歌起生效,正在说的那句会说完。

## 天气和时间

天气来自 [Open-Meteo](https://open-meteo.com),不用 API key,每 10 分钟更新。
时间用这台电脑的时钟(选别的城市只换天气,不换时间)。天气的位置按这个顺序取:

1. 页面上选过的城市(点天气那一行搜索)
2. `WEATHER_LAT` + `WEATHER_LON`
3. 按公网 IP 自动定位(`ipapi.co`),城市级精度
4. 都失败就不提天气

开了 VPN 时自动定位可能落在别的城市,在页面上选一下即可。
验证:`cd server && npm run weather:smoke`。

## 数据和隐私

收听记录、不喜欢名单、所选城市和聊天记录存在本机的 `server/state.db`;红心和
不喜欢的歌在 `server/user/` 里另有一份文本。下面这些会发到外部:

| 发给谁 | 内容 |
|---|---|
| 你配置的大模型 | 人设、`server/user/` 里的内容、时间天气、最近对话和歌曲、收听记录摘要 |
| 网易云 | 搜歌、播放、红心 |
| 语音服务 | DJ 要说的话 |
| `ipapi.co` | 你的公网 IP(只在没选城市、没填经纬度时) |
| Open-Meteo | 经纬度、搜索的城市名 |

## 架构

- **`server/`** — Node.js:Express API、WebSocket、SQLite、大模型适配、网易云
  查询和播放、语音合成与缓存。
- **`web/`** — Vite + React 页面,当遥控器用。

```text
人设 + 你的语料 + 时间天气 + 最近记录 → 大模型 → { say, play[], reason, segue }
  → 在网易云搜歌并核对
  → 合成 DJ 语音
  → 本机播放(ncm-cli + mpv)
  → WebSocket 推给页面
```

