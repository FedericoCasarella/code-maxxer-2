import { request } from 'node:http'

/**
 * A call to the app. Not fetch: it gives up with "fetch failed" when an answer takes over 5 minutes, and a build in the
 * terminal or a scan can take longer. How long a call may last is decided by the app, call by call.
 */
export const post = (url: string, token: string, body: unknown) =>
  new Promise<any>((ok, fail) => {
    const data = Buffer.from(JSON.stringify(body))
    const req = request(url, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': data.length, 'x-cm2-token': token } }, (res) => {
      const got: Buffer[] = []
      res.on('data', (d) => got.push(d))
      res.on('error', fail)
      res.on('end', () => {
        try {
          ok(JSON.parse(Buffer.concat(got).toString('utf8')))
        } catch {
          fail(new Error(`code-maxxer did not answer (HTTP ${res.statusCode})`))
        }
      })
    })
    req.on('error', fail)
    req.end(data)
  })
