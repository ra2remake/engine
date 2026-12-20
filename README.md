# 纯模拟核心

实现确定性对局，不内置国家、单位、地图、媒体或 BOT。无须浏览器、文件服务或图形设备。模块按以下方向组合。

- `packages/contracts` 与 `mod-api` 描述协议、校验和扩展接口。`content` 编译 Pack、校验覆盖和内容锁。
- `packages/simulation` 负责帧推进，`input` 和 `output` 负责输入批次及授权观察，`session` 管理席位，`persistence` 封装文件。
- `modules/tactics` 实现通用 RTS 战术与经济规则解释器。这里包括现有引擎支持的机制和标签，具体数值和对象由外部 Pack 提供。
- `apps/network.ts` 定义 WebSocket 消息、依赖校验和 MOD 网络扩展。`apps/network-output.ts` 将授权的初始观察和连续增量合成为只读 `ObservationPort`。`apps/headless/` 提供仅 Node 使用的包发现与描述符读取。
- `apps/mods.ts` 支持依赖排序、级联停用、外部管理策略和分层装配。`apps/play.ts` 提供 `scenario`。`apps/local-match.ts` 和 `records.ts` 处理对局、存档、回放与校验。

```ts
import { scenario } from '@ra2remake/engine/apps/play.js'
const compiled = scenario(packs, mapId)
const match = compiled.start(42)
const seat = match.openSeat('p1', 1)
match.startRecording()
match.advanceBlock(60)
const observed = seat.output.query()
const tape = match.finishRecording()
match.close()
const replay = compiled.replay(tape)
replay.advanceBlock(60)
replay.close()
```

上述 `packs` 必须含有一份有效地图。`localMatch(packs,id,seed,false)` 不传控制器时全部席位由宿主提交输入。使用 `saveGame`、`recording` 和 `readRecord` 保存与恢复。服务端须自行校验请求所属席位，不应将宿主对象交给远端玩家。上级目录的 `tests/integration.test.mjs` 有不加载任何正式 MOD 的用例。唯一运行时第三方依赖是 `@noble/hashes`。

## 构建与迁移

包名 `@ra2remake/engine`。声明的运行和类型依赖包括 `@noble/hashes`。使用 Node.js 22.15 以上版本和 npm。多库工作区先在根目录执行 `npm ci` 和 `npm run build`。单独迁移时保留源码层级，将内部依赖按包名放入目标 npm workspace，先构建依赖，再在本库运行 `npm run build`。`dist` 提供 ESM，导入路径使用 `.js`。

本库有独立的 Git 历史，默认禁止 npm 发布。迁移时核对依赖版本和本地资源，发布前检查授权及 `npm pack --dry-run` 清单。
