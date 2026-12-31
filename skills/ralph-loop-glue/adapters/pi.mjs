import { nextPrompt, sessionContext } from './core.mjs'

export default function ralph(pi) {
  // Sessions we have already replayed a pass for: their next settle is a
  // continuation, so a missing pass marker can still recover the run.
  const continuing = new Set()
  pi.on('before_agent_start', (event, ctx) => {
    const sessionId = ctx?.sessionManager?.getSessionId?.()
    if (typeof sessionId !== 'string' || sessionId.length === 0) return
    const content = sessionContext(event?.prompt, 'pi:' + sessionId)
    if (content) return { message: { customType: 'ralph-loop-glue', content, display: false } }
  })
  pi.on('agent_settled', (event, ctx) => {
    if (event?.aborted) return
    const sessionId = ctx?.sessionManager?.getSessionId?.()
    if (typeof sessionId !== 'string' || sessionId.length === 0) return
    try {
      const last = event.messages?.at(-1) ?? ctx.sessionManager?.getBranch?.()?.at(-1)?.message
      if (last?.role !== 'assistant' || ['aborted', 'error'].includes(last.stopReason)) return
      const message = typeof last.content === 'string'
        ? last.content
        : Array.isArray(last.content)
          ? last.content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n')
          : ''
      const prompt = nextPrompt({ cwd: ctx.cwd, session: 'pi:' + sessionId, message, continuing: continuing.has(sessionId) })
      if (prompt) {
        pi.sendUserMessage(prompt)
        continuing.add(sessionId)
      }
    } catch (error) {
      console.error('Ralph continuation skipped:', error?.message ?? String(error))
    }
  })
}
