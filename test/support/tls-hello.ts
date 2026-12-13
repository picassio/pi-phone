// A TLS ClientHello's fingerprint fields, for the tests that compare pi-phone's handshakes with agy's (agy-wire, agy-tls).

/** The fields of a TLS ClientHello (one record, as read off the socket) that make its fingerprint. */
export function parseHello(bytes: Buffer) {
    const u16 = (at: number) => bytes.readUInt16BE(at);
    let at = 5 + 4 + 2 + 32;

    at += 1 + bytes[at]!;
    const ciphers: number[] = [];

    for (let end = at + 2 + u16(at), each = at + 2; each < end; each += 2) {
        ciphers.push(u16(each));
    }

    at += 2 + u16(at);
    at += 1 + bytes[at]!;
    const extensions: number[] = [];
    const hello = { ciphers, extensions, groups: [] as number[], keyShares: [] as number[], sigalgs: [] as number[], alpn: [] as string[], versions: [] as number[] };
    const list16 = (from: number) => Array.from({ length: u16(from) / 2 }, (_, index) => u16(from + 2 + index * 2));

    for (let end = at + 2 + u16(at), each = at + 2; each < end; ) {
        const type = u16(each);
        const body = each + 4;

        extensions.push(type);

        if (type === 10) {
            hello.groups = list16(body);
        } else if (type === 13) {
            hello.sigalgs = list16(body);
        } else if (type === 43) {
            hello.versions = Array.from({ length: bytes[body]! / 2 }, (_, index) => u16(body + 1 + index * 2));
        } else if (type === 16) {
            for (let name = body + 2; name < body + 2 + u16(body); name += 1 + bytes[name]!) {
                hello.alpn.push(bytes.subarray(name + 1, name + 1 + bytes[name]!).toString());
            }
        } else if (type === 51) {
            for (let share = body + 2; share < body + 2 + u16(body); share += 4 + u16(share + 2)) {
                hello.keyShares.push(u16(share));
            }
        }

        each = body + u16(each + 2);
    }

    return hello;
}

/** Whether `bytes` holds a whole TLS record (a ClientHello fits in one). */
export const wholeRecord = (bytes: Buffer) => bytes.length >= 5 && bytes.length >= 5 + bytes.readUInt16BE(3);
