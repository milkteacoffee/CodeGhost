export async function runPreparedCommand(invoke, request) {
  const { ticket } = await invoke('prepare_command', { request });
  try {
    return await invoke('exec_command', { ...request, commandTicket: ticket });
  } finally {
    await invoke('discard_command', { ticket });
  }
}
