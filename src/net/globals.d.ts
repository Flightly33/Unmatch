// Web-platform globals present in Node >= 18 and every modern browser. Declared here because
// src/net is compiled without DOM typings (it must run unchanged on the Node server).
interface TextEncoder {
  encode(input?: string): Uint8Array;
}
declare const TextEncoder: { new (): TextEncoder };
interface TextDecoder {
  decode(input?: Uint8Array): string;
}
declare const TextDecoder: { new (label?: string): TextDecoder };
