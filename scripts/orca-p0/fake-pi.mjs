// Disposable JSONL agent fixture. Never loads a model, account, or user configuration.
let buffer = ''
let state = { sessionFile: process.env.PI_CODING_AGENT_DIR + '/fixture.jsonl', isStreaming: false, isCompacting: false, pendingMessageCount: 0 }
const send = value => process.stdout.write(JSON.stringify(value) + '\n')
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  buffer += chunk
  let end
  while ((end = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, end)
    buffer = buffer.slice(end + 1)
    if (!line) continue
    const frame = JSON.parse(line)
    const reply = data => send({ type: 'response', command: frame.type, id: frame.id, success: true, data })
    if (frame.type === 'prompt') {
      state.isStreaming = true
      reply({})
      send({ type: 'agent_start' })
      send({ type: 'message_end', message: { role: 'user', content: frame.message } })
    } else if (frame.type === 'get_state') reply(state)
    else if (frame.type === 'get_session_stats') reply({})
    else if (frame.type === 'fixture_emit') {
      state = { ...state, ...frame.state }
      for (const event of frame.events) {
        const encoded = Buffer.from(JSON.stringify(event) + '\n')
        if (frame.fragment) {
          for (let index = 0; index < encoded.length; index += 7) process.stdout.write(encoded.subarray(index, index + 7))
        } else process.stdout.write(encoded)
      }
      reply({ pid: process.pid })
    } else if (frame.type === 'fixture_environment') {
      reply({ home: process.env.HOME, credentialPresent: ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GITHUB_TOKEN'].some(key => Boolean(process.env[key])) })
    } else reply({})
  }
})
