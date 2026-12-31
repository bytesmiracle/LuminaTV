/**
 * 代理响应的统一加固：上游内容以本站域名返回，绝不能被浏览器当作页面或脚本执行，
 * 否则任意外部网页都能读取本站的本地数据、冒用登录会话。
 */

/** 能在本站域名下执行脚本的类型（SVG 用作 <img> 很常见，保留类型并由 sandbox 约束） */
const ACTIVE_TYPE_RE = /^(text\/html|application\/xhtml\+xml|text\/xml|application\/xml|[^;]*(java|ecma)script)/i;

/**
 * 给转发响应加安全头，并把可执行类型改成二进制流。
 * 不直接拒绝：部分片源会把视频分片伪装成 .html，播放器只取字节，不看类型。
 */
export function hardenProxyHeaders(headers: Headers): Headers {
  const type = headers.get('content-type')?.trim();
  if (!type || ACTIVE_TYPE_RE.test(type)) headers.set('Content-Type', 'application/octet-stream');
  headers.set('Content-Security-Policy', "sandbox; default-src 'none'");
  headers.set('X-Content-Type-Options', 'nosniff');
  return headers;
}

/** 网页 / 接口 / 纯文本类型：正常的直播流不会这样声明（字幕除外） */
export function isDocumentType(contentType: string): boolean {
  const type = contentType.split(';', 1)[0].trim().toLowerCase();
  if (type === 'text/vtt') return false;
  return type.startsWith('text/') || /json|xml|javascript/.test(type);
}

/** 按文件头判断是否为流媒体：TS / FLV / ID3 / ADTS·MP3 / fMP4 */
export function looksLikeMedia(head: Uint8Array): boolean {
  const ascii = Buffer.from(head.subarray(0, 12)).toString('latin1');
  return (
    head[0] === 0x47 ||
    ascii.startsWith('FLV') ||
    ascii.startsWith('ID3') ||
    (head[0] === 0xff && (head[1] & 0xe0) === 0xe0) ||
    /^(ftyp|styp|moof|moov|sidx)$/.test(ascii.slice(4, 8))
  );
}

/** 读出首块用于判断，并返回内容完整的新流 */
export async function peekBody(
  body: ReadableStream<Uint8Array<ArrayBuffer>>
): Promise<{ head: Uint8Array; body: ReadableStream<Uint8Array<ArrayBuffer>> }> {
  const reader = body.getReader();
  const first = await reader.read();
  const head = first.value ?? new Uint8Array(0);
  let pending = !first.done;
  return {
    head,
    body: new ReadableStream<Uint8Array<ArrayBuffer>>({
      async pull(controller) {
        if (pending) {
          pending = false;
          controller.enqueue(head);
          return;
        }
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      cancel: (reason) => reader.cancel(reason),
    }),
  };
}
