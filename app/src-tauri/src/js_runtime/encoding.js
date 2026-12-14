((encode, createDecoder, encodeAscii) => {
  class TextEncoder {
    get encoding() { return 'utf-8'; }
    encode(input = '') {
      const text = String(input);
      // ASCII maps directly to UTF-8; retain UTF-16 replacement semantics otherwise.
      if (!/[^\x00-\x7f]/.test(text)) return encodeAscii(text);
      // Unicode正则仅匹配孤立代理项；有效代理对按一个码点保留，再直接交给原生UTF-8编码。
      return encode(text.replace(/[\uD800-\uDFFF]/gu, '\uFFFD'));
    }
    encodeInto(input, destination) {
      if (!(destination instanceof Uint8Array)) throw new TypeError('目标必须为 Uint8Array');
      const text = String(input);
      let read = 0, written = 0;
      for (const point of text) {
        const code = point.codePointAt(0);
        const length = code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
        if (written + length > destination.byteLength) break;
        written += length;
        read += point.length;
      }
      destination.set(this.encode(text.slice(0, read)));
      return {read, written};
    }
  }
  class TextDecoder {
    #decode;
    #fatal;
    #ignoreBOM;
    constructor(label = 'utf-8', options = {}) {
      const name = String(label).replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '').toLowerCase();
      if (!['utf-8', 'utf8', 'unicode-1-1-utf-8'].includes(name)) throw new RangeError('原生运行时当前仅支持 UTF-8 解码');
      this.#fatal = Boolean(options.fatal);
      this.#ignoreBOM = Boolean(options.ignoreBOM);
      this.#decode = createDecoder(this.#fatal, this.#ignoreBOM);
    }
    get encoding() { return 'utf-8'; }
    get fatal() { return this.#fatal; }
    get ignoreBOM() { return this.#ignoreBOM; }
    decode(input, options = {}) {
      let bytes;
      if (input === undefined) bytes = new Uint8Array();
      else if (ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
      else if (input instanceof ArrayBuffer) bytes = new Uint8Array(input);
      else throw new TypeError('输入必须是 BufferSource');
      return this.#decode(bytes, Boolean(options.stream));
    }
  }
  return {TextEncoder, TextDecoder};
})
