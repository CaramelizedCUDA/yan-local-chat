declare function sessionHeaderName(value: any): string;
declare function chatTransportScope(baseUrl: any, api: any): { baseUrl: string; api: string } | null;
declare function scopedChatTransport(
  declared: any,
  baseUrl: any,
  api: any
): { baseUrl: string; api: string; sessionHeader: string; identifyClient: boolean } | null;
