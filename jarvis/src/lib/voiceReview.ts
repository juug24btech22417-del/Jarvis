// Voice inputs from the desktop and paired phones share the same review policy.
export function needsVoiceReview(text: string) {
  return /^\/|\b(delete|send|purchase|pay|install|remove|transfer|buy|organize|rename|write|move|undo|confirm|approve|trash|erase|publish|share|upload|execute|shutdown|restart|revert|format)\b/i.test(text.trim());
}
