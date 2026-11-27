// Item 50: reads the TLS certificate an address presents, and nothing more. A TLS handshake with the
// host name as SNI, any certificate accepted (it is only read: self-signed is normal in a homelab, and
// nothing is sent that a wrong certificate could expose), the peer certificate taken when the handshake
// completes, and the connection closed at once. No HTTP request and no application data is ever written;
// the socket is never read either. A timeout covers the connection and the handshake together.
import tls from 'node:tls';
import net from 'node:net';
import type { X509Certificate } from 'node:crypto';
import { describeCertificate, type CertificateInfo } from '../lib/x509';

export interface TlsReadOptions { host: string; port: number; timeoutMs?: number }

/** A connection error in words the owner can act on, never a stack. */
function say(err: NodeJS.ErrnoException, where: string): Error {
  const code = err.code ?? '';
  const text = code === 'ENOTFOUND' || code === 'EAI_AGAIN' ? `The name ${where.replace(/:\d+$/, '')} could not be resolved`
    : code === 'ECONNREFUSED' ? `Connection refused on ${where}`
      : code === 'ECONNRESET' ? `${where} closed the connection during the TLS handshake`
        : code === 'ETIMEDOUT' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH' ? `No answer from ${where}`
          : /protocol version|unsupported protocol|no protocols available/i.test(err.message) ? `${where} offers only TLS older than 1.2, which is not read`
            : /wrong version number|packet length too long|unknown protocol|http request/i.test(err.message) ? `${where} does not answer with TLS`
              // OpenSSL's reason without its codes and source path ("...:SSL routines:<function>:<reason>:<file>:...").
              : `${where}: ${(/SSL routines:[^:]*:([^:]+)/.exec(err.message)?.[1] ?? err.message.split('\n')[0]).slice(0, 200)}`;
  return Object.assign(new Error(text), { code });
}

export function readPeerCertificate(o: TlsReadOptions): Promise<CertificateInfo> {
  const host = o.host.replace(/^\[(.*)\]$/, '$1');
  const where = `${net.isIPv6(host) ? `[${host}]` : host}:${o.port}`;
  return new Promise((resolve, reject) => {
    let done = false;
    const socket = tls.connect({
      host,
      port: o.port,
      // SNI only for a name: an IP address is not sent as a server name (RFC 6066).
      servername: net.isIP(host) ? undefined : host,
      // Read, not trusted: the certificate's own dates and names are what is shown.
      rejectUnauthorized: false,
    });
    const finish = (fn: () => void, graceful = false) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (graceful) {
        // The end of the handshake (the client's Finished) still goes out, then TLS's close_notify
        // alert and the end of the connection: no application data. Whatever is left after a second
        // is cut, so a server that keeps the connection open costs nothing.
        socket.end();
        setTimeout(() => socket.destroy(), 1000).unref();
      } else {
        socket.destroy();
      }
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(Object.assign(new Error(`No answer from ${where} within ${Math.round((o.timeoutMs ?? 10_000) / 1000)} s`), { code: 'ETIMEDOUT' }))), o.timeoutMs ?? 10_000);
    socket.once('secureConnect', () => {
      // Taken, then closed: nothing is written to the connection.
      let x: X509Certificate | undefined;
      try {
        x = socket.getPeerX509Certificate();
      } catch { /* none */ }
      finish(() => {
        if (!x) reject(new Error(`${where} completed the handshake without a certificate`));
        else {
          try {
            resolve(describeCertificate(x));
          } catch (err) {
            reject(err as Error);
          }
        }
      }, true);
    });
    socket.on('error', (err: NodeJS.ErrnoException) => finish(() => reject(say(err, where))));
    socket.once('close', () => finish(() => reject(new Error(`${where} closed the connection before the handshake completed`))));
  });
}
