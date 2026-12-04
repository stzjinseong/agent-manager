import type { Register } from 'claude-code'

// 클로드 키우기(agent-manager) 워커에만 넣는 mod. 입력칸 위 막대(플러그인마다 한 줄)를 서버로 보내 채팅 보기에 같은 줄을 그린다.
// 채팅 보기는 터미널을 덮어 막대가 안 보이고, 막대 내용은 트랜스크립트 · 훅 어디에도 남지 않는다. AbovePromptList 가 모든 줄이 정해진 뒤 한 번 받는다
let last = ''
let target: { url: string; token: string } | null | undefined

export const register: Register = (on) => {
  on('ui.render', { component: 'AbovePromptList' }, async ($, e, next) => {
    if (e.surface === 'terminal') {
      if (target === undefined) {
        const [w, port, file] = await Promise.all([$.env.get('AGENT_MANAGER_WORKER'), $.env.get('AGENT_MANAGER_PORT'), $.env.get('AGENT_MANAGER_TOKEN_FILE')])
        const token = file ? String(await $.fs.read(file).catch(() => '')).trim() : ''
        target = w && port && token ? { url: `http://127.0.0.1:${port}/band?w=${encodeURIComponent(w)}`, token } : null
      }
      // 접힌 막대(ctrl+x ctrl+a)는 터미널에도 안 보이므로 채팅에서도 뺀다
      const rows = e.props.isCollapsed || e.props.hasSurvey ? [] : e.props.rows.map((r) => ({ plugin: r.plugin, tree: r.tree }))
      const body = JSON.stringify({ rows })
      if (target && body !== last) {
        last = body
        $.http.fetch(target.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-am-token': target.token }, body, timeoutMs: 2000 }).catch(() => { last = '' })
      }
    }
    return next(e)
  }).catch(($, e, next) => next(e))
}
