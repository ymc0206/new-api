[![星算ZC API · New API 多模型网关](assets/xingsuan-banner.svg)](https://api.xingsuanzc.top)

<p align="center">
  <a href="https://api.xingsuanzc.top"><strong>星算中转站</strong></a> ·
  <a href="https://api.xingsuanzc.top/pricing">模型广场</a> ·
  <a href="https://api.xingsuanzc.top/site-status">站点状态</a> ·
  <a href="https://image.xingsuanzc.top">生图工作台</a> ·
  <a href="https://github.com/ymc0206/new-api">星算源码</a>
</p>

<a id="xingsuan-new-api"></a>

# 星算ZC API · New API

星算ZC API 提供统一的多模型 API 接入，支持 OpenAI、Claude、Gemini 等模型协议，以及渠道管理、API 密钥、分组、用量查询和计费管理。客户可使用本站密钥接入兼容的客户端，也可通过星算生图工作台使用图片模型。

本项目基于 [QuantumNous/new-api](https://github.com/QuantumNous/new-api) 进行二次开发，保留上游的网关、用户、计费、渠道和模型管理能力，并独立维护本项目的功能、部署配置和生产镜像。

本仓库由星算维护，保留官方项目及衍生分支的 Git 提交历史、作者署名和许可证。默认维护分支为 `xingsuan`，发布镜像为 `ghcr.io/ymc0206/new-api`。站长微信为 `y2542374252`。

| 我想做什么 | 从这里开始 |
| --- | --- |
| 调用模型 | [接入指南](#connect) · [接口速查](#protocols) |
| 了解项目 | [功能](#features) · [界面预览](#gallery) |
| 自建服务 | [部署](#production) · [初始化](#setup) · [排错](#troubleshooting) |
| 管理 QQ 群 | [QQ 机器人](#qq-bot) |
| 参与开发 | [本地开发](#local-dev) · [代码导航](#source-map) |

<a id="gallery"></a>

## 界面预览

点击图片查看原图。价格、用量和插件安装状态均为模拟数据。

| 数据看板 | 模型广场 |
| --- | --- |
| [![数据看板，按模型查看调用趋势和用量](assets/screenshots/dashboard.zh-CN.jpg)](assets/screenshots/dashboard.zh-CN.jpg) | [![模型广场，筛选模型并对比价格](assets/screenshots/models.zh-CN.jpg)](assets/screenshots/models.zh-CN.jpg) |
| **使用日志** | **插件市场** |
| [![使用日志，查看单次请求的用量和时延](assets/screenshots/usage-logs.zh-CN.jpg)](assets/screenshots/usage-logs.zh-CN.jpg) | [![插件市场，浏览与管理任务插件](assets/screenshots/plugin-marketplace.zh-CN.jpg)](assets/screenshots/plugin-marketplace.zh-CN.jpg) |

<details>
<summary><strong>展开查看 8 款首页模板</strong></summary>

| New API 原版 | 钴蓝 |
| --- | --- |
| ![New API 原版](web/public/images/home/templates/original.webp) | ![钴蓝](web/public/images/home/templates/cobalt.webp) |
| **蜜橙** | **星轨** |
| ![蜜橙](web/public/images/home/templates/papaya.webp) | ![星轨](web/public/images/home/templates/orbit.webp) |
| **极光** | **模型中枢** |
| ![极光](web/public/images/home/templates/aurora.webp) | ![模型中枢](web/public/images/home/templates/atlas.webp) |
| **创作空间** | **棱镜** |
| ![创作空间](web/public/images/home/templates/studio.webp) | ![棱镜](web/public/images/home/templates/prism.webp) |

</details>

<a id="features"></a>

## 本项目功能

| 场景 | 可以做什么 | 控制台入口 |
| --- | --- | --- |
| 接入多个供应商 | 设置模型映射、渠道优先级与权重，配置同渠道重试、冷却和渠道亲和性 | 渠道管理、模型管理 |
| 为团队分配访问权限 | 给一把密钥配置多个分组，分别控制启用状态、冷却和亲和性 | API 密钥 |
| 定位失败请求 | 按请求 ID 查日志，管理员可沿上游请求 ID 链路排查重试，用户只看到授权范围内的字段 | 使用日志、审计日志 |
| 观察服务质量 | 对比分组请求成功率和缓存命中率，查看官方服务状态，定时运行模型测试并单独重试异常结果 | 状态监控、模型检测 |
| 管理账单和发票 | 用户查看计费历史、申请开票，管理员核对订单、充值统计与开票状态 | 钱包、充值统计、发票管理 |
| 运营站点 | 切换首页模板，发布公告，配置签到、抽奖和兑换码 | 系统设置、个人设置 |
| 接入 QQ 群 | 发送状态图、查询公开模型和价格、推送渠道故障与恢复通知、审核入群申请 | 系统设置 → 运维 → QQ 机器人 |

<a id="connect"></a>

## 发出第一条请求

1. 打开[星算模型广场](https://api.xingsuanzc.top/pricing)，选一个支持聊天的模型，记下完整模型 ID 和可用分组。
2. 打开[星算 API 密钥](https://api.xingsuanzc.top/keys)，创建密钥并选择能使用该模型的分组。确认账户有可用额度或有效订阅。
3. 在兼容 OpenAI 的客户端填写下表。自建用户将域名换成自己的网关地址。

| 客户端字段 | 填写内容 |
| --- | --- |
| Base URL | `https://api.xingsuanzc.top/v1` |
| API Key | 在本站创建的 API 密钥。上游密钥只保存在管理员配置的渠道中 |
| Model | 当前密钥有权访问的完整模型 ID，保留原有大小写和前缀 |

### 用命令行验证

以下示例使用 Bash 和 curl。在同一个终端中执行，输入密钥时不会回显。先查当前密钥能访问的模型，再从返回的 `data` 数组中选择一个支持 Chat Completions 的 `id`。

```bash
BASE_URL="https://api.xingsuanzc.top/v1"
read -rsp 'API Key > ' NEW_API_KEY
echo

curl --fail-with-body -sS "$BASE_URL/models" \
  -H "Authorization: Bearer $NEW_API_KEY"
```

将下面的 `your-model-id` 换成选好的 ID。**这一步会实际调用模型，可能产生费用。**

```bash
curl --fail-with-body -sS "$BASE_URL/chat/completions" \
  -H "Authorization: Bearer $NEW_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"your-model-id","messages":[{"role":"user","content":"请用一句话介绍自己。"}]}'
```

收到回复后，在 `choices[0].message.content` 查看文本。在控制台的「使用日志」中可以核对这次调用的模型、分组、耗时和用量。测试完执行 `unset NEW_API_KEY`。

<details>
<summary><strong>使用 Python 和 OpenAI SDK</strong></summary>

用 `python -m pip install openai` 安装 SDK。保存以下代码为 `hello.py`，运行 `python hello.py`。如果没有导出环境变量 `NEW_API_KEY`，程序会提示输入密钥。运行示例会调用模型，可能产生费用。

```python
import os
from getpass import getpass

from openai import OpenAI

client = OpenAI(
    base_url="https://api.xingsuanzc.top/v1",
    api_key=os.getenv("NEW_API_KEY") or getpass("API Key > "),
)

stream = client.chat.completions.create(
    model=input("Model ID > ").strip(),
    messages=[{"role": "user", "content": "用一句话解释流式输出。"}],
    stream=True,
)
for chunk in stream:
    if chunk.choices:
        print(chunk.choices[0].delta.content or "", end="", flush=True)
print()
```

</details>

<a id="protocols"></a>

## 接口速查

下表的路径从站点根域名开始。SDK 已设置 `/v1` 时，避免拼出 `/v1/v1/...`。具体能力取决于模型和渠道，尤其是工具调用、多模态输入、推理参数和 WebSocket。

| 用途 | 请求路径 |
| --- | --- |
| 模型列表 | `GET /v1/models` · `GET /v1/codex/models` |
| OpenAI 对话 | `POST /v1/chat/completions` · `POST /v1/responses` |
| Anthropic Messages | `POST /v1/messages` |
| Gemini 原生接口 | `POST /v1beta/models/{model}:generateContent` · `POST /v1beta/models/{model}:streamGenerateContent` |
| 实时对话 | WebSocket 连接 `/v1/realtime` 或 `/v1/responses` |
| 生成与编辑图片 | `POST /v1/images/generations` · `POST /v1/images/edits` |
| 语音与转写 | `POST /v1/audio/speech` · `POST /v1/audio/transcriptions` |
| 向量与重排 | `POST /v1/embeddings` · `POST /v1/rerank` |

接口定义可查阅 [模型调用 OpenAPI](docs/openapi/relay.json) 和 [管理接口 OpenAPI](docs/openapi/api.json)。使用 CC Switch 或 Magpie 时，也可以从「API 密钥」页导入客户端配置。导入内容可能包含密钥，请勿分享链接或截图。

<a id="qq-bot"></a>

## QQ 机器人

群内 @ 机器人发送 `菜单` 即可查看按钮。查询公开信息无需绑定，账号操作需要先完成对应的私聊或群聊绑定。

在群里只 @ 机器人、打招呼或道谢时，机器人会直接接话。启用 AI 对话后，遇到需要查询或分析的问题，机器人会先简短回应，再结合上下文回答。比如问 `分组 怎么选` 会由 AI 解答，发送 `分组状态 default` 会直接返回统计结果。菜单、抽奖、签到、绑定和带请求 ID 的查错由后端直接处理。多行解答使用 Markdown，先给结论，再列建议。普通问答不附网站链接，明确索要地址时才提供。QQ 明确拒绝富文本时会改发纯文本。全站用户统计、后台设置和他人记录不在查询范围内。

启用聊天后，图文提问会发送给所选内置或外接模型的服务商。请先遮住密钥和个人信息。模型只能请求复查本人的错误、查询指定公开分组、全部公开分组或指定模型的各公开分组状态。服务端逐次检查群、成员、指令开关和可见范围，不接受模型指定用户或请求 ID。

启用 AI 对话后，在群内 @ 机器人说 `分组`、`分组状态` 或 `状态` 就能看总览。直接发 `gpt-6.3` 可查对应模型在各公开分组的状态。简称匹配多个版本时，@ 机器人回复序号或完整模型名即可选择。接着问 `延迟呢` 或 `缓存率呢` 会重新查询刚才的对象。复杂问题由 AI 结合上下文理解，查询范围仍由后端校验。

上下文按机器人、群和成员隔离，单个后端实例在内存中最多保留最近 6 轮短对话，闲置 15 分钟后失效。图片和原始日志不进入历史。请求 ID 仅作本机短时复查引用，每次查询都会重新校验账号绑定。群内 @ 机器人发送 `清空上下文` 可清除自己的记录。

| 发送内容 | 机器人响应 |
| --- | --- |
| `状态` | 近 30 分钟的分组可用率、每分钟的状态色条、本小时缓存命中率和平均延迟。优先展示可用率较低的分组，最多展示 16 个 |
| `状态 分组名` 或 `分组状态 分组名` | 每个公开模型一行，展示近 30 分钟的可用率和分钟时间轴，以及本小时的缓存命中率、平均延迟。每页 12 个模型，发送 `状态 分组名 2` 翻页。没有公开模型时仅展示分组汇总 |
| `状态 完整模型名` 或 `模型状态 完整模型名` | 只有一个公开分组时展示该模型的详情卡。多个分组时按近 30 分钟可用率从高到低排列，同分时优先显示本小时平均延迟更低的分组。模型和分组同名时用 `模型状态` 指定模型 |
| `分组 分组名` | 查看公开说明、倍率和支持的模型数量。也可以发 `分组 完整模型名` 查询该模型的分组状态 |
| `模型 关键词` 或 `价格 完整模型名` | 查询站点对访客公开的模型或价格 |
| 群内 @ 机器人，附图提问 | 由配置的聊天模型直接理解图片。需要支持图片输入的模型，每次最多 4 张，合计不超过 6 MiB |
| `全部分组状态` | 本小时的可用率（请求成功率）、平均延迟和缓存命中率。缓存以读取的缓存 Token 占输入 Token 的比例统计，无数据时显示 `—` |
| `报错 429` | 优先由 AI 解释原因和排查步骤，未启用 AI 或模型服务不可用时返回通用建议，无需绑定 |
| `查错 请求ID` | 仅核对本群已绑定账号最近 24 小时的本人错误记录 |
| 私聊发送 `绑定` | 选择私聊或群聊，补上用户名后发送，按提示到网站「个人设置」确认 |
| `余额`、`签到`、`抽奖 3` | 对已绑定账号执行相应操作，具体取决于站点开关和可用次数 |

<details>
<summary><strong>查看群状态图示例</strong></summary>

![QQ 群状态卡片，展示成功、慢请求、失败和无样本四种情况](assets/screenshots/qq-status.zh-CN.png)

发送 `状态 claude` 可查看该分组中每个公开模型的状态。

![QQ 单组状态卡片，展示可用率、缓存率、平均延迟与分钟时间轴](assets/screenshots/qq-group-status.zh-CN.png)

发送 `状态 claude-sonnet-4-5`，如果只有一个公开分组，卡片只展示该模型在这个分组的指标。

![QQ 单模型单分组状态卡片](assets/screenshots/qq-model-status.zh-CN.png)

图中为模拟数据。色条从左到右每格代表一分钟，取该分钟最差的状态。绿色表示成功，黄色表示耗时至少 10 秒的成功请求，红色表示失败，灰色表示无数据。缓存率缺失时显示 `—`。机器人状态接口不返回调用次数或逐条请求记录。图片发送失败时，机器人会改发文字摘要。

</details>

<details>
<summary><strong>管理员配置回调、通知群与入群审核</strong></summary>

1. 在「系统设置 → 运维 → QQ 机器人」填写 AppID 和 AppSecret，启用并保存。配置持久化依赖固定的 `CRYPTO_SECRET` 或 `SESSION_SECRET`。
2. 在 [QQ 开放平台](https://q.qq.com/) 将回调设为自己站点的 `https://你的域名/api/qqbot/webhook`。订阅 `GROUP_AT_MESSAGE_CREATE` 接收群内提及，订阅 `C2C_MESSAGE_CREATE` 接收私聊。
3. 邀请机器人入群并 @ 一次。在「管理」里给识别到的群设置备注，选中「允许的 QQ 群」并保存。需要故障提醒时，再选择通知群。
4. 如需自动审批，将机器人设为群管理员，订阅 `GROUP_JOIN_REQUEST`，在后台选择自动审批的群。将 QQ 群设置为回答问题后由管理员审核，只设置一个问题「网站用户名」或「站点用户名」。
5. 如需 AI 对话，在「内置」模式下选择有额度上限且余额充足的专用 API 密钥，再选择模型。分组和路由策略沿用密钥配置。选择「外接」时填写服务地址、密钥和模型。两种方式的「推理强度」均可选低、中、高，默认低。
6. 需要识别自然语言留言时，在「通用设置 → QQ 群管理」打开「AI 辅助入群审核」并保存。开关默认关闭，对所有自动审批群生效。常规答案先在本站核验。未匹配的留言可能在替换可识别的账号信息后发送给对话模型服务商，并产生模型费用。模型仅分类，本站核验原文中的账号并选择拒绝提示。AI 超时或异常时沿用原规则。

申请人可填写网站用户名，或填写同一正常账号的注册邮箱和用户 ID，例如 `alice@example.com ID：293`。填错会收到拒绝理由。入群不验证账号归属，也不会自动绑定账号。对成员身份有严格要求的群应保留人工审核。

</details>

<a id="production"></a>

## 本项目生产部署

本项目的生产环境只运行当前仓库构建的二开版本，不使用上游 `calciumion/new-api` 镜像。

[生产 Compose](docker-compose.yml) 只启动 `new-api` 应用。它依赖已运行的 PostgreSQL、Redis 和反向代理。[docker-compose.current.yml](docker-compose.current.yml) 兼容旧部署。新部署使用 `docker-compose.yml`，其中还包含单点登录、默认语言和节点名等配置。

```text
浏览器 / SDK ── HTTPS ──▶ Nginx Proxy Manager
                               │
                         new-api:3000
                          ├── postgres:5432
                          ├── redis:6379
                          └── 上游模型服务
```

### 1. 准备网络和目录

在有 Docker Compose v2 的服务器上执行。以下命令假设是首次部署，宿主机上的 `3000` 端口未被占用。

```bash
git clone --branch xingsuan https://github.com/ymc0206/new-api.git
cd new-api
docker network inspect nginx --format '{{.Name}}' || docker network create nginx
mkdir -p /root/newapi/data /root/newapi/logs
cp -n .env.example .env
chmod 600 .env
```

将外部数据库、Redis 和代理接入同一个 `nginx` 网络。确认应用能通过别名 `postgres` 和 `redis` 访问相应服务。无需将数据库和 Redis 端口开放到公网。

### 2. 填写环境变量

编辑根目录的 `.env`。前五项是当前 Compose 的必填项，下面只展示格式。将占位值替换为自己的配置，用 `openssl rand -hex 32` 生成一次会话密钥并妥善保存。

```dotenv
POSTGRES_USER=your_postgres_user
POSTGRES_PASSWORD=replace_with_database_password
POSTGRES_DB=new-api
REDIS_CONN_STRING=redis://:replace_with_redis_password@redis:6379/0
SESSION_SECRET=replace_with_generated_secret

TZ=Asia/Shanghai
DEFAULT_LANGUAGE=zh-CN
SESSION_COOKIE_SECURE=true
SESSION_COOKIE_TRUSTED_URL=https://console.example.com
```

- 将 `https://console.example.com` 换成浏览器实际访问的 HTTPS 来源。仅用一个域名时可以不填 `SESSION_COOKIE_DOMAIN`。
- Compose 根据 `POSTGRES_*` 拼接容器内的 `SQL_DSN`。连接串中的用户名或密码如含 `@`、`#`、`/` 等保留字符，需要按 URL 规则编码。
- 持久化 `SESSION_SECRET`，多节点保持一致。更换它会影响现有登录，默认使用它加密的机器人设置也可能无法读取。不要提交 `.env`。

<details>
<summary><strong>多子域共享登录</strong></summary>

仅在这些子域全部由你管理、且确实需要共享登录时设置根域 Cookie。下面使用星算域名说明配置格式，实际可信来源应按各服务的登录需求填写。

```dotenv
SESSION_COOKIE_SECURE=true
SESSION_COOKIE_TRUSTED_URL=https://api.xingsuanzc.top,https://image.xingsuanzc.top
SESSION_COOKIE_DOMAIN=xingsuanzc.top
USER_AUTH_CACHE_TTL_SECONDS=3
```

`SESSION_COOKIE_DOMAIN` 填写根域名，例如 `xingsuanzc.top`。该示例仅用于需要共享登录且全部由自己管理的子域。

可信来源按协议、域名和端口精确匹配，多个来源用英文逗号隔开，不加路径。切换共享域后如果浏览器仍发送旧的同名 Cookie，清除相关域名的旧 Cookie 后重新登录。OAuth 和支付回调还需要单独核对系统设置中的服务器地址及可信站点。详见[认证与会话指南](docs/authentication.md)。

</details>

### 3. 启动并检查

默认使用星算发布镜像 `ghcr.io/ymc0206/new-api:latest`。生产部署可固定到已验证的版本标签，例如 `ghcr.io/ymc0206/new-api:v2026.12.24-2`。需要包含尚未发布的源码变更时，将 `docker compose pull new-api` 换成 `docker compose build --pull new-api`。

```bash
docker compose config --quiet
docker compose pull new-api
docker compose up -d --no-build new-api
docker compose ps
curl --fail-with-body -sS http://127.0.0.1:3000/api/status
```

待容器健康检查通过，确认 `/api/status` 返回 HTTP 200 且 `success` 为 `true`。若未就绪，执行 `docker compose logs --tail=100 new-api` 查看启动日志。

### 4. 配置反向代理

在 Nginx Proxy Manager 中将公网域名转发到 `http://new-api:3000`，配置 HTTPS 证书、WebSocket 升级和适合长连接的读取超时。流式接口需关闭代理缓冲，避免等到整段回答生成后才返回。

应用端口仅绑定到宿主机回环地址，公网访问应通过 Nginx Proxy Manager 转发到 `new-api:3000`，不要直接暴露服务器的 `3000` 端口。

<a id="setup"></a>

### 5. 初始化并接通第一个模型

1. 首次启动时限制管理入口的访问范围，在浏览器打开自己的站点，按初始化向导创建管理员。
2. 在「渠道管理」添加已获授权的上游服务，填写接口地址、上游密钥和模型列表，分配分组并运行渠道测试。
3. 在控制台检查目标模型的定价。在「用户管理」确认测试用户能使用目标分组，并有可用额度或订阅。
4. 为测试用户创建 API 密钥，按[接入指南](#connect)查询模型并发出一条请求。最后在「使用日志」确认请求落到了预期分组。

> [!IMPORTANT]
> 仅接入获得授权的模型服务。对外提供服务前，请确认上游协议、隐私保护、日志留存和所在地的合规要求。

<details>
<summary><strong>升级、备份与回滚准备</strong></summary>

- 升级前备份外部 PostgreSQL、`.env`、`/root/newapi/data` 和 `/root/newapi/logs`，记录当前镜像摘要与 Git 提交。确认有可恢复的备份后再升级。
- PostgreSQL 数据由外部 PostgreSQL 容器自己的 volume 管理，重建 New API 应用容器不会删除数据库。
- 先阅读目标版本的升级说明，关注数据库迁移。若表结构已改变，仅切回旧镜像可能无法恢复服务。

```bash
git pull --ff-only
docker compose config --quiet
docker compose pull new-api
docker compose up -d --force-recreate --no-build new-api
docker compose ps
curl --fail-with-body -sS http://127.0.0.1:3000/api/status
```

只改了 `.env` 时，检查配置后重建应用容器即可。单独执行 `docker compose restart new-api` 不会重新加载 Compose 的环境变量。

</details>

<a id="local-dev"></a>

## 本地开发

调试阶段使用宿主机 Go 后端和 Bun/Rsbuild 前端，不启动 New API 应用容器。根模块要求 [Go 1.26.10](go.mod)，前端使用 React 19、TypeScript、Rsbuild 和 Tailwind CSS 4。首次运行要先生成 `web/dist`，因为 Go 编译时会嵌入其中的静态文件。

**终端一 · 获取源码并启动后端**

```bash
git clone --branch xingsuan https://github.com/ymc0206/new-api.git
cd new-api
(cd web && bun install --frozen-lockfile && bun run build)
if [ ! -f .env ]; then
  (umask 077 && printf 'SESSION_SECRET=%s\n' "$(openssl rand -hex 32)" > .env)
fi
HOST=127.0.0.1 PORT=3000 go run .
```

未设置 `SQL_DSN` 时默认使用 SQLite。后端启动会执行数据库迁移，已有 `.env` 时请先确认它指向开发数据库。通过本地 HTTP 调试时，关闭 `SESSION_COOKIE_SECURE` 并留空可信来源和共享域。

**终端二 · 从仓库根目录启动热更新**

```bash
cd web
VITE_REACT_APP_SERVER_URL=http://127.0.0.1:3000 bun run dev --port 3002
```

打开 [http://localhost:3002](http://localhost:3002)，首次使用按[初始化步骤](#setup)配置。开发服务器将 `/api`、`/v1`、`/v1beta`、`/mj` 和 `/pg` 转给后端。修改前端通常会自动刷新，修改 Go 代码后需要重启后端。

<details>
<summary><strong>已有 PostgreSQL 开发环境和本机启动脚本</strong></summary>

[scripts/dev-local.sh](scripts/dev-local.sh) 从根目录读取 `.env`。它默认使用 `/root/workspace/.tools` 下的 `go/bin/go` 和 `bun/bin/bun`，可通过 `TOOLS_DIR` 改变工具目录。请先安装前端依赖并构建一次。

脚本未读到 `SQL_DSN` 时会用 `POSTGRES_*` 拼接本机 PostgreSQL 地址。Redis 按需配置。脚本和上面的双终端方式二选一，已有进程时先确认端口和启动方式。

```bash
scripts/dev-local.sh start
scripts/dev-local.sh status
scripts/dev-local.sh restart-backend
scripts/dev-local.sh stop
```

脚本日志位于 `dev-logs/backend-console.log` 和 `dev-logs/frontend-console.log`。

</details>

<a id="source-map"></a>

## 代码导航

| 任务 | 从哪里读起 |
| --- | --- |
| 追踪一次请求 | [路由](router/) → [中间件](middleware/) → [控制器](controller/) → [上游适配](relay/) |
| 修改业务规则或数据访问 | [service](service/) · [model](model/) · [setting](setting/) |
| 理解协议转换和分词 | [RelayKit](relaykit/README.md) · [TokenKit](tokenkit/README.md) |
| 扩展图片、视频等异步任务 | [任务插件 API v1](pluginkit/v1.md) · [示例插件](plugins/tasks/) |
| 排查 QQ 事件与状态统计 | [QQ 回调](pkg/qqbot/webhook.go) · [入群审批](pkg/qqbot/admission.go) · [性能指标](pkg/perf_metrics/) |
| 调整控制台与首页 | [功能模块](web/src/features/) · [共享组件](web/src/components/) · [首页模板](web/src/features/home/) |

贡献前阅读[项目约定](AGENTS.md)和[前端约定](web/AGENTS.md)。在仓库根目录用 `make test` 检查 Go 模块。前端在 `web/` 下执行 `bun run test`、`bun run lint`、`bun run typecheck` 和 `bun run build`。

<a id="troubleshooting"></a>

## 常见问题

| 现象 | 优先检查 |
| --- | --- |
| 官网能打开，调用却返回 401 | 确认当前密钥属于所填网关，且未过期或停用。OpenAI 接口使用 `Authorization: Bearer …` |
| 能列出模型，调用时提示无可用渠道 | 核对模型 ID、密钥分组、渠道启用状态和该接口的协议支持。模型列表无法保证上游此刻可用 |
| 收到 429 | 查看响应中的错误信息和请求 ID，区分站点限流、反向代理限流和上游限流。避免立即重复提交 |
| 刷新页面又跳到登录页 | 核对固定的 `SESSION_SECRET`、浏览器访问域名和 `SESSION_COOKIE_TRUSTED_URL`，确认代理正确传递公开域名 |
| 流式输出一次性出现 | 对比直连和代理结果，检查代理缓冲、读取超时以及客户端是否按流读取 |
| QQ 群申请一直待处理 | 核对管理员身份、事件订阅、自动审批群和审核问题。风险提示、未知问题或查询故障会保留人工处理 |

提交问题时请附版本、部署方式、复现步骤及脱敏日志。不要粘贴 API 密钥、Cookie 或完整的 `.env`。

## 上游与许可证

本项目基于 [QuantumNous/new-api](https://github.com/QuantumNous/new-api) 开发。上游文档可在 [New API 官方文档](https://docs.newapi.pro/) 查阅。

本项目遵循 [GNU Affero General Public License v3.0](./LICENSE)，并保留上游项目要求的来源链接和署名。使用、修改和部署本项目时，请同时遵守许可证、上游服务条款及所在地法律法规。

<details>
<summary><strong>上游 New API 原文、合作伙伴、技术参考和许可</strong></summary>

**An AI gateway for models, applications, and agents**

## 上游项目

以下链接用于保留上游项目来源与参考信息；本项目的生产部署仍使用本仓库构建的二开镜像。

<p align="center">
  <a href="https://raw.githubusercontent.com/Calcium-Ion/new-api/main/LICENSE">
    <img src="https://img.shields.io/github/license/Calcium-Ion/new-api?color=brightgreen" alt="license">
  </a><!--
  --><a href="https://github.com/Calcium-Ion/new-api/releases/latest">
    <img src="https://img.shields.io/github/v/release/Calcium-Ion/new-api?color=brightgreen&include_prereleases" alt="release">
  </a><!--
  --><a href="https://hub.docker.com/r/CalciumIon/new-api">
    <img src="https://img.shields.io/badge/docker-dockerHub-blue" alt="docker">
  </a>
  <a href="https://atomgit.com/QuantumNous/new-api" target="_blank">
    <img alt="AtomGit G-Star" src="https://atomgit.com/QuantumNous/new-api/star/badge.svg"/>
  </a>
</p>

<p align="center">
  <a href="https://trendshift.io/repositories/20180" target="_blank">
    <img src="https://trendshift.io/api/badge/repositories/20180" alt="QuantumNous%2Fnew-api | Trendshift" style="width: 250px; height: 55px;" width="250" height="55"/>
  </a>
  <br>
  <a href="https://hellogithub.com/repository/QuantumNous/new-api" target="_blank">
    <img src="https://api.hellogithub.com/v1/widgets/recommend.svg?rid=539ac4217e69431684ad4a0bab768811&claim_uid=tbFPfKIDHpc4TzR" alt="Featured｜HelloGitHub" style="width: 250px; height: 54px;" width="250" height="54" />
  </a><!--
  -->
  <a href="https://atomgit.com/QuantumNous/new-api" target="_blank">
    <img alt="AtomGit G-Star" src="https://atomgit.com/QuantumNous/new-api/star/new_badge.svg" width="250" height="55" />
  </a>
</p>

<p align="center">
  <a href="#screenshots">Screenshots</a> •
  <a href="#capabilities">Capabilities</a> •
  <a href="#quick-start">Quick start</a> •
  <a href="#deployment">Deployment</a> •
  <a href="#development">Development</a> •
  <a href="#documentation">Documentation</a>
</p>

## 📝 Project Description

New API is a self-hosted AI gateway for applications, agents, and teams. Connect upstream model services, expose a consistent API to your clients, and manage routing, access, usage, and costs in one place.

Use it to share authorized model access across a team, switch providers without configuring every client again, or operate a private multi-model service with a web console. Upstreams include OpenAI, Anthropic, Google Gemini, Azure OpenAI, AWS Bedrock, Vertex AI, DeepSeek, Qwen, and other compatible services.

> [!IMPORTANT]
> - This project is intended solely for lawful and authorized AI API gateway, organization-level authentication, multi-model management, usage analytics, cost accounting, and private deployment scenarios.
> - Users must lawfully obtain upstream API keys, accounts, model services, and interface permissions, and must comply with upstream terms of service and applicable laws and regulations.
> - Users should ensure their use complies with upstream terms of service and applicable laws and regulations.
> - When providing generative AI services to the public, users should comply with applicable regulatory requirements and fulfill all filing, licensing, content safety, real-name verification, log retention, tax, and upstream authorization obligations required by their jurisdiction.

<!-- -->

> [!WARNING]
> When operating this project as a public generative AI service or API resale service, users should first complete all required filing, licensing, content safety, real-name verification, log retention, tax, payment, and upstream authorization obligations.

---

<a id="screenshots"></a>

## Screenshots

Accounts, channels, plugin installation states, usage, prices, and costs shown below are simulated data. The marketplace displays the official plugin catalog. Click an image to view it at full size.

| Usage dashboard | Plugin marketplace |
| --- | --- |
| [![Usage dashboard with simulated requests, costs, and performance metrics](assets/screenshots/dashboard.en.jpg)](assets/screenshots/dashboard.en.jpg) | [![Official plugin marketplace with simulated installation status](assets/screenshots/plugin-marketplace.en.jpg)](assets/screenshots/plugin-marketplace.en.jpg) |
| **Model square** | **Usage logs** |
| [![Model square with simulated model pricing and availability](assets/screenshots/models.en.jpg)](assets/screenshots/models.en.jpg) | [![Usage logs with simulated tokens, costs, and response times](assets/screenshots/usage-logs.en.jpg)](assets/screenshots/usage-logs.en.jpg) |

---

## 🤝 Trusted Partners

<p align="center">
  <em>No particular order</em>
</p>

<p align="center">
  <a href="https://www.cherry-ai.com/" target="_blank">
    <img src="./docs/images/cherry-studio.png" alt="Cherry Studio" height="80" />
  </a><!--
  --><a href="https://github.com/iOfficeAI/AionUi/" target="_blank">
    <img src="./docs/images/aionui.png" alt="Aion UI" height="80" />
  </a><!--
  --><a href="https://bda.pku.edu.cn/" target="_blank">
    <img src="./docs/images/pku.png" alt="Peking University" height="80" />
  </a><!--
  --><a href="https://www.aliyun.com/" target="_blank">
    <img src="./docs/images/aliyun.png" alt="Alibaba Cloud" height="80" />
  </a><!--
  --><a href="https://io.net/" target="_blank">
    <img src="./docs/images/io-net.png" alt="IO.NET" height="80" />
  </a>
</p>

---

## 🙏 Special Thanks

<p align="center">
  <a href="https://www.jetbrains.com/?from=new-api" target="_blank">
    <img src="https://resources.jetbrains.com/storage/products/company/brand/logos/jb_beam.png" alt="JetBrains Logo" width="120" />
  </a>
</p>

<p align="center">
  <strong>Thanks to <a href="https://www.jetbrains.com/?from=new-api">JetBrains</a> for providing free open-source development license for this project</strong>
</p>

---

<a id="capabilities"></a>

## Capabilities

| Area | What you can do |
| --- | --- |
| Model access | Use OpenAI Chat Completions, Responses, Anthropic Messages, and Gemini APIs; stream responses and use tools, reasoning, and multimodal inputs where supported |
| Routing | Configure model mappings, channel priorities and weights, retries, channel affinity, and multiple upstream keys |
| Usage and costs | Manage quotas, subscriptions, usage logs, cache accounting, and expression-based pricing for different usage tiers |
| Access control | Manage users, groups, fine-grained permissions, and API key restrictions; use OAuth/OIDC, passkeys, two-factor authentication, and login session management |
| Asynchronous tasks | Extend image, video, and other task APIs with JavaScript plugins, including task status and output retrieval |
| Web console | Configure channels and models, inspect usage and audit logs, and try models in the playground; available in English, Simplified Chinese, Traditional Chinese, French, Japanese, Russian, and Vietnamese |

### Protocols and endpoints

| Interface | Common endpoints |
| --- | --- |
| OpenAI Chat / Responses | `POST /v1/chat/completions`, `POST /v1/responses` |
| Anthropic Messages | `POST /v1/messages` |
| Gemini | `POST /v1beta/models/{model}:generateContent`, `POST /v1beta/models/{model}:streamGenerateContent` |
| Realtime / Responses WebSocket | `GET /v1/realtime`, `GET /v1/responses` (WebSocket upgrade) |
| Images / audio | `/v1/images/generations`, `/v1/images/edits`, `/v1/audio/speech`, `/v1/audio/transcriptions`, `/v1/audio/translations` |
| Embeddings / rerank | `POST /v1/embeddings`, `POST /v1/rerank` |
| Task plugins | `POST /v1/tasks/{pluginKey}`, `GET /v1/tasks/{taskId}`, plus routes declared by each plugin |

[RelayKit](./relaykit/README.md) provides request, response, and streaming conversion between the four text protocols. Available features depend on the channel, upstream model, and conversion path; protocol-specific tools and fields may not map exactly. WebSocket support also requires a compatible upstream and channel configuration.

This README describes the current source tree. Check the release notes for the version you deploy.

<a id="quick-start"></a>

> 以下快速开始、Compose 和扩展开发命令为上游参考。星算版本的生产部署参阅[本项目生产部署](#production)，使用 `ghcr.io/ymc0206/new-api` 镜像及外部 PostgreSQL、Redis。日常开发使用 `scripts/dev-local.sh start` 启动宿主机进程，前端端口为 3002。

## Quick start

### Try locally with Docker

This starts a single instance with SQLite and binds it to localhost:

```bash
mkdir -p data
docker run --name new-api -d --restart unless-stopped \
  -p 127.0.0.1:3000:3000 \
  -e TZ=Asia/Shanghai \
  -v "$(pwd)/data:/data" \
  calciumion/new-api:latest
```

Open [http://localhost:3000](http://localhost:3000) and complete the setup wizard to create the administrator account. The `data` directory persists the SQLite database across container replacements.

### Make your first request

1. Add a channel with your upstream API key, available models, and group assignment; run a channel test.
2. Configure model pricing and ensure the user has quota or a valid subscription.
3. Create an API key in the console with access to the same group and models.
4. Set your client's base URL to `http://localhost:3000/v1` for OpenAI-compatible clients and use the **New API-issued key**.

Set `NEW_API_KEY` in your shell to that key. List the models accessible to it:

```bash
curl --fail-with-body http://localhost:3000/v1/models \
  -H "Authorization: Bearer ${NEW_API_KEY}"
```

Then call Responses, replacing `your-enabled-model` with an enabled model that supports this interface:

```bash
curl --fail-with-body http://localhost:3000/v1/responses \
  -H "Authorization: Bearer ${NEW_API_KEY}" \
  -H "Content-Type: application/json" \
  -d '{"model":"your-enabled-model","input":"Hello!"}'
```

<a id="deployment"></a>

## Deployment

### Docker Compose

The repository's [Compose configuration](https://github.com/QuantumNous/new-api/blob/main/docker-compose.yml) starts **New API + PostgreSQL + Redis** by default. It also contains examples for MySQL and a separate ClickHouse log database.

```bash
git clone https://github.com/QuantumNous/new-api.git
cd new-api
```

Before starting, edit `docker-compose.yml`: replace the database and Redis example passwords in both the services and connection strings, and set a persistent random `SESSION_SECRET` (generate one with `openssl rand -hex 32`). For an HTTPS console, configure `SESSION_COOKIE_SECURE=true` and `SESSION_COOKIE_TRUSTED_URL` with its exact public HTTPS origin.

```bash
docker compose up -d
docker compose logs -f new-api
```

### Storage and configuration

| Component | Options |
| --- | --- |
| Main database | SQLite, MySQL ≥ 5.7.8, or PostgreSQL ≥ 9.6 |
| Separate log database | Configure with `LOG_SQL_DSN`; also supports ClickHouse |
| Cache | Optional Redis plus in-memory caching; use shared Redis when application nodes need shared rate limits |
| Container platforms | Linux amd64 / arm64 |

| Variable | Purpose |
| --- | --- |
| `SQL_DSN` | Main database connection; unset uses SQLite |
| `LOG_SQL_DSN` | Optional separate log database connection |
| `REDIS_CONN_STRING` | Redis connection string |
| `SESSION_SECRET` | Persistent authentication secret; all nodes must use the same value |
| `CRYPTO_SECRET` | Defaults to `SESSION_SECRET`; nodes sharing Redis must use the same effective value |
| `SESSION_COOKIE_SECURE` | Set to `true` for an HTTPS console; enables Secure refresh cookies and strict refresh/logout origin checks |
| `SESSION_COOKIE_TRUSTED_URL` | Required in Secure mode: comma-separated exact HTTPS origins, without paths or wildcards; leave unset for local HTTP |
| `TRUSTED_PROXIES` | Trusted reverse-proxy IPs/CIDRs, or `none`; explicitly configure for your network |

See the [environment example](./.env.example), [environment reference](https://docs.newapi.ai/en/docs/installation/config-maintenance/environment-variables), and [authentication and session guide](./docs/authentication.md) for full configuration. Configure container variables in Compose's `environment` or `env_file`; copying `.env.example` alone does not inject variables into the container.

For production, put the console behind HTTPS and configure your reverse proxy for streaming and WebSocket upgrades. Persist and back up the database and mounted data. Multi-node deployments must share the main database and authentication secrets; separate Redis instances or in-memory rate limiters count limits independently per node. The session guide describes propagation behavior for each topology.

Pin an image version from [Releases](https://github.com/QuantumNous/new-api/releases), review its upgrade notes, and back up before upgrading. The `latest` tag follows published builds and can change; migrations and compatibility must be assessed for your existing installation.

**Existing Compose deployments** need `stop_grace_period: 3m` under the `new-api` service in the local `docker-compose.yml`. Pulling a new image leaves this file unchanged. On the first upgrade, run `docker compose up -d --timeout 180 new-api` to give the old container up to three minutes to finish active requests and write pending batch updates to the database.

<a id="development"></a>

## Development and extensions

The backend uses Go and Gin. The web console uses React 19, TypeScript, Rsbuild, TanStack, and Tailwind CSS 4. Use Bun for frontend dependencies and scripts; see [go.mod](./go.mod) for the Go language baseline and [Dockerfile](./Dockerfile) for the container build toolchain.

Build the frontend before starting the backend, which embeds `web/dist`:

```bash
# Repository root
cd web
bun install --frozen-lockfile
bun run build
cd ..
go run .
```

In a second terminal, start the frontend development server:

```bash
cd web
bun run dev -- --port 5173
```

Open [http://localhost:5173](http://localhost:5173); the development server proxies API requests to the backend on port 3000. For a containerized development backend, see [docker-compose.dev.yml](./docker-compose.dev.yml) and the `make dev` target in [makefile](./makefile).

| Location | Responsibility |
| --- | --- |
| `router/`, `middleware/`, `controller/` | HTTP routes, access checks, and API handlers |
| `relay/` | Upstream adapters and request routing |
| `service/`, `model/` | Business logic and persistence |
| [relaykit/](./relaykit/README.md) | Independently buildable Go module for protocol DTOs and conversions |
| [plugins/tasks/](./plugins/tasks/) | JavaScript task plugins; see [Task Plugin API v1](./pluginkit/v1.md) for authoring and host boundaries |
| `web/` | Web console; see [frontend conventions](./web/AGENTS.md) |
| [electron/](./electron/README.md) | Desktop wrapper and packaging |

Read [AGENTS.md](./AGENTS.md) before contributing. Run checks appropriate to your change, including `make test` for the Go modules and `bun check -b`, `bun run lint`, `bun run test`, and `bun run build` in `web/` for frontend changes. Changes to RelayKit must also pass `GOWORK=off go build ./...` from `relaykit/`.

<a id="documentation"></a>

## Documentation and community

| Resource | Link |
| --- | --- |
| Official documentation | [Guides](https://docs.newapi.ai/en/docs) · [Installation](https://docs.newapi.ai/en/docs/installation) · [API reference](https://docs.newapi.ai/en/docs/api) |
| Project exploration | [DeepWiki](https://deepwiki.com/QuantumNous/new-api) |
| Questions and discussion | [FAQ](https://docs.newapi.ai/en/docs/support/faq) · [Community](https://docs.newapi.ai/en/docs/support/community-interaction) |
| Bugs and feature requests | [GitHub Issues](https://github.com/QuantumNous/new-api/issues) |
| Security reports | Follow the [security policy](./.github/SECURITY.md) for private reporting |

For bug reports, include the version, deployment method, reproduction steps, and redacted logs. Documentation, translations, provider integrations, and focused regression tests are all welcome contributions.

---

## 🔗 Related Projects

### Upstream Projects

| Project | Description |
|------|------|
| [One API](https://github.com/songquanpeng/one-api) | Original project base |
| [Midjourney-Proxy](https://github.com/novicezk/midjourney-proxy) | Midjourney interface support |

### Supporting Tools

| Project | Description |
|------|------|
| [new-api-key-tool](https://github.com/Calcium-Ion/new-api-key-tool) | Key quota query tool |
| [new-api-horizon](https://github.com/Calcium-Ion/new-api-horizon) | New API high-performance optimized version |

---

## 📜 License

This project is licensed under the [GNU Affero General Public License v3.0 (AGPLv3)](./LICENSE).

Additional terms under AGPLv3 Section 7 apply. Modified versions must preserve
the author attribution notice `Frontend design and development by New API
contributors.` in the appropriate legal notices and in any prominent about,
legal, footer, or attribution location presented by the user interface.

Modified versions that present a user interface must also preserve a visible
link to the original project: <https://github.com/QuantumNous/new-api>.

This is an open-source project developed based on [One API](https://github.com/songquanpeng/one-api) (MIT License).

If your organization's policies do not permit the use of AGPLv3-licensed software, or if you wish to avoid the open-source obligations of AGPLv3, please contact us at: [support@quantumnous.com](mailto:support@quantumnous.com)

See [NOTICE](./NOTICE) and [third-party licenses](./THIRD-PARTY-LICENSES.md) for attribution and dependency notices.

---

## 🌟 Star History

<div align="center">

[![Star History Chart](https://api.star-history.com/svg?repos=Calcium-Ion/new-api&type=Date)](https://star-history.com/#Calcium-Ion/new-api&Date)

</div>

---

<div align="center">

### 💖 Thank you for using New API

If this project is helpful to you, welcome to give us a ⭐️ Star！

**[Official Documentation](https://docs.newapi.ai/en/docs)** • **[Issue Feedback](https://github.com/Calcium-Ion/new-api/issues)** • **[Latest Release](https://github.com/Calcium-Ion/new-api/releases)**

<sub>Built with ❤️ by QuantumNous</sub>

</div>

</details>

[返回顶部](#xingsuan-new-api)
