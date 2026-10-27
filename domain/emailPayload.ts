export type EmailPayload = {
  gmailMessageId: string;
  from: string;
  subject: string;
  receivedAt: number;
  text?: string;
  html?: string;
};
