/**
 * OpenAI-compatible message content parts (text + vision image URLs) and
 * helpers for detecting endpoints that reject image content.
 */

export interface TextContentPart {
  type: 'text';
  text: string;
}

export interface ImageUrlContentPart {
  type: 'image_url';
  image_url: { url: string };
}

export type ChatContentPart = TextContentPart | ImageUrlContentPart;

/** MessageBox content: plain string (most messages) or multipart for vision. */
export type ChatMessageContent = string | null | ChatContentPart[];

/** Build the multipart content array for a user message with image data URLs. */
export function buildUserContentWithImages(
  text: string,
  imageDataUrls: string[]
): ChatContentPart[] | string {
  const images = (imageDataUrls || []).filter((url) => typeof url === 'string' && url.trim());
  if (images.length === 0) return text;
  const parts: ChatContentPart[] = [];
  if (text) parts.push({ type: 'text', text });
  for (const url of images) {
    parts.push({ type: 'image_url', image_url: { url } });
  }
  return parts;
}

/**
 * Replace multipart image content with the text-only portions. Used to retry
 * against text-only models when an endpoint rejects multimodal messages.
 */
export function flattenContentPartsToText<T extends { content: ChatMessageContent }>(
  messages: T[]
): T[] {
  return messages.map((msg) => {
    if (!Array.isArray(msg.content)) return msg;
    const text = msg.content
      .filter((part): part is TextContentPart => part?.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('\n\n');
    return { ...msg, content: text };
  });
}

/** True when a non-2xx response likely means "images are not supported". */
export function isVisionUnsupportedStatus(status: number, detail?: string): boolean {
  if (status !== 400 && status !== 415 && status !== 422) return false;
  const lower = (detail || '').toLowerCase();
  if (!lower) return false;
  return /image|vision|multimodal|multi-modal|content.*(array|part|type)|input_audio|image_url|unsupported.*(content|part)/i.test(
    lower
  );
}

/**
 * Build a text-only copy of a messages array regardless of which endpoint
 * helper receives it (used when a model rejects image content).
 */
export function stripImagesFromMessages<T extends { messages: Array<{ content: unknown }> }>(
  req: T
): T {
  return {
    ...req,
    messages: flattenContentPartsToText(
      req.messages as Array<{ content: ChatMessageContent }>
    ),
  };
}
