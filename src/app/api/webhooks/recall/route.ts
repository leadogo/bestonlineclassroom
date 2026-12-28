import { recallChat } from "@/lib/recall-chat";

export const maxDuration = 60;

export async function POST(request: Request) {
  return recallChat(request);
}
