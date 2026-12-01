export const PUBLIC_WEB_URL: string = (
  (process.env.EXPO_PUBLIC_PUBLIC_WEB_URL as string) || "http://192.168.100.23:8000"
).replace(/\/$/, "");

export function buildTicketUrl(ticketNumber) {
  if (!ticketNumber) return PUBLIC_WEB_URL;
  return `${PUBLIC_WEB_URL}/public-ticket/${ticketNumber}`;
}