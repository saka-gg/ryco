/** The newest reply that is finished and says something, which is what "last reply" means. */
export function latestReply<
  Message extends { readonly role: string; readonly text: string; readonly streaming: boolean },
>(messages: ReadonlyArray<Message>): Message | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role === "assistant" && !message.streaming && message.text.trim() !== "") {
      return message;
    }
  }
  return null;
}
