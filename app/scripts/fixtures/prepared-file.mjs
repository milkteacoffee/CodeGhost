export async function runPreparedFile(invoke, operation, parameters) {
  const fileTicket = await invoke('prepare_file_action', { operation, parameters });
  try {
    return await invoke(operation, { ...parameters, fileTicket });
  } finally {
    await invoke('discard_file_action', { ticket: fileTicket });
  }
}
