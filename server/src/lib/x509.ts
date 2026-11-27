// Item 50: what the certificate watch shows of a certificate, from Node's own X.509 parser: who it
// names, who issued it, from when to when, its SHA-256 fingerprint and whether it signed itself. A
// certificate comes from a server the owner pointed the app at, so every text in it is untrusted:
// control characters removed and lengths cut. Used by the TLS reader (transport/tls-cert.ts) and for
// the app's own certificate file (services/certificates.ts); no connection is made here.
import crypto from 'node:crypto';

export interface CertificateInfo {
  /** The subject's common name, if it has one. */
  subject: string | null;
  /** The issuer, readable: its common name and organisation. */
  issuer: string;
  /** The names it is valid for: DNS names and IP addresses (subjectAltName). */
  names: string[];
  notBefore: string;
  notAfter: string;
  /** "AB:CD:...", as Node writes it (and as Proxmox shows it). */
  fingerprint256: string;
  /** Issued by itself: the issuer is the subject and its own key verifies the signature. */
  selfSigned: boolean;
}

const clean = (s: string, n: number) => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

/** "CN=a\nO=b" (Node's form) as pairs; a value may itself hold an escaped newline, which stays text. */
function fields(dn: string): Array<[string, string]> {
  return dn.split('\n').map((l) => {
    const i = l.indexOf('=');
    return i > 0 ? [l.slice(0, i).trim(), l.slice(i + 1)] as [string, string] : ['', l] as [string, string];
  });
}
const field = (dn: string, key: string) => fields(dn).find(([k]) => k === key)?.[1] ?? null;

/** "CN, O", or the whole name when it has neither. */
export function readableName(dn: string): string {
  const cn = field(dn, 'CN');
  const o = field(dn, 'O');
  const parts = [cn, o && o !== cn ? o : null].filter((x): x is string => !!x);
  return clean(parts.length ? parts.join(', ') : fields(dn).map(([k, v]) => (k ? `${k}=${v}` : v)).join(', '), 200) || 'unknown';
}

/** The DNS names and IP addresses of a subjectAltName ("DNS:a, IP Address:1.2.3.4"), at most 50. */
export function altNames(san: string | undefined): string[] {
  const out: string[] = [];
  for (const part of (san ?? '').split(/,\s*/)) {
    const m = /^(DNS|IP Address):(.+)$/.exec(part.trim());
    if (m) out.push(clean(m[2].replace(/^"|"$/g, ''), 253));
  }
  return [...new Set(out)].filter(Boolean).slice(0, 50);
}

function isoOf(text: string): string {
  const d = new Date(text);
  if (Number.isNaN(d.getTime())) throw new Error(`The certificate has a date that cannot be read: ${clean(text, 40)}`);
  return d.toISOString();
}

export function describeCertificate(x: crypto.X509Certificate): CertificateInfo {
  let selfSigned = false;
  try {
    selfSigned = x.issuer === x.subject && x.verify(x.publicKey);
  } catch { /* a key type Node cannot verify with: not known to be self-signed */ }
  const cn = field(x.subject, 'CN');
  return {
    subject: cn ? clean(cn, 253) : null,
    issuer: readableName(x.issuer),
    names: altNames(x.subjectAltName),
    notBefore: isoOf(x.validFrom),
    notAfter: isoOf(x.validTo),
    fingerprint256: x.fingerprint256,
    selfSigned,
  };
}

/** The first certificate of a PEM file (a leaf, then its chain). */
export function certificateFromPem(pem: string | Buffer): CertificateInfo {
  const text = String(pem);
  const first = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.exec(text)?.[0];
  if (!first) throw new Error('The file holds no PEM certificate');
  return describeCertificate(new crypto.X509Certificate(first));
}
