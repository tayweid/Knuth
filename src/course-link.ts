// Also listed in index.html's connect-src. A link may supply a course
// document, never a local path, a private resource or an arbitrary host.
export const COURSE_ORIGINS = ['https://econ-0150.tayweid.io', 'https://econ-0100.tayweid.io'];

export async function courseFile(source: string): Promise<File> {
  const url = new URL(source);
  if (!COURSE_ORIGINS.includes(url.origin) || url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('Use an HTTPS link to a supported course site.');
  }
  const name = decodeURIComponent(url.pathname.slice(url.pathname.lastIndexOf('/') + 1));
  if (!/^[^/\\\u0000-\u001f]+\.(py|ipynb)$/i.test(name)) {
    throw new Error('Choose a .py or .ipynb file.');
  }
  const response = await fetch(url, {
    credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${name}`);
  if (response.headers.get('Content-Type')?.toLowerCase().includes('text/html')) {
    throw new Error('The link returned a web page instead of a notebook.');
  }
  return new File([await response.blob()], name);
}
