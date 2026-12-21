export const GRAPH_SCOPES = Object.freeze({
  filesRead: ['Files.Read'],
  filesWrite: ['Files.ReadWrite'],
  filesReadAll: ['Files.Read.All'],
  filesWriteAll: ['Files.ReadWrite.All'],
  shares: ['Files.ReadWrite'],
  sitesRead: ['Sites.Read.All'],
  sitesWrite: ['Sites.ReadWrite.All'],
  mailSend: ['Mail.Send'],
  calendarRead: ['Calendars.ReadBasic'],
  calendarWrite: ['Calendars.ReadWrite'],
  channelMessage: ['ChannelMessage.Send'],
  chatMessage: ['ChatMessage.Send'],
} as const);
