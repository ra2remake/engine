import { compile } from './index.js'
import type { Pack } from './index.js'
import type { Fields } from '../contracts/data.js'

const suggestions: [RegExp, string][] = [
  [/DEPENDENCY_CYCLE/, '检查 requires 和 loadAfter，移除环中的一条依赖。'],
  [/DEPENDENCY_MISSING|VERSION_CONFLICT/, '按错误中的包 ID 和精确版本安装依赖。'],
  [/UNDECLARED_OVERRIDE/, '确认要覆盖的来源，在补丁的 replaces 中声明包 ID，或改用算术补丁。'],
  [/DUPLICATE/, '检查是否重复加载包、重复命名，或对已有项使用了 add。'],
  [
    /UNKNOWN_ACTION|UNKNOWN_CONDITION|UNKNOWN_EVENT/,
    '检查触发器类型和机制注册表，确认模块已启用且版本匹配。',
  ],
  [/UNKNOWN_|MISSING_|MAP_MISSING/, '检查命名空间、引用路径、依赖和补丁顺序。'],
  [/CONFLICT/, '移除互相冲突的内容包。'],
  [/INVALID_INTEGER/, '使用允许范围内的整数，检查定点倍率和数字单位。'],
]
export function inspectContent<R extends object>(
  sources: readonly Pack[],
  mapId: string,
  parse: (tables: Fields, mapId: string) => R,
  path?: string[],
) {
  try {
    const { lock, changes, explain } = compile(sources, mapId, parse)
    const origins = path ? explain(path) : changes.map(({ op, source, path }) => ({ op, source, path }))
    return { ok: true as const, lock, origins, problems: [] }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const suggestion =
      suggestions.find(([key]) => key.test(message))?.[1] ?? '检查包清单、字段类型和格式版本。'
    return { ok: false as const, problems: [{ message, suggestion }] }
  }
}
