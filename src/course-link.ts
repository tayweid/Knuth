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

// Ask before editing. The Save click supplies the user gesture Chrome
// requires for the native folder picker. Escape continues without saving.
export function offerCourseFolder(name: string, canPick: boolean, save: () => Promise<boolean>, done: () => void) {
  const dialog = document.createElement('dialog');
  dialog.id = 'course-folder';
  dialog.setAttribute('aria-labelledby', 'course-title');
  dialog.setAttribute('aria-describedby', 'course-detail');
  dialog.innerHTML = `
    <h2 id="course-title"></h2>
    <p id="course-detail"></p>
    <p role="alert" hidden></p>
    <div><button type="button">Continue without saving</button><button type="button" autofocus></button></div>`;
  dialog.querySelector('h2')!.textContent = canPick ? `Save ${name}?` : `Download ${name}?`;
  dialog.querySelector('#course-detail')!.textContent = canPick
    ? 'Choose a folder just for this exercise. Knuth autosaves your notebook, Python outputs and plots there. Your code can read and update CSVs by name, including in subfolders.'
    : 'Use desktop Chrome or Edge to autosave and read local CSVs. In this browser, download a new copy after making changes.';
  const error = dialog.querySelector<HTMLElement>('[role="alert"]')!;
  const [skip, choose] = dialog.querySelectorAll('button');
  choose.textContent = canPick ? 'Save…' : 'Download';
  skip.onclick = () => dialog.close();
  dialog.oncancel = (event) => { if (choose.disabled) event.preventDefault(); };
  choose.onclick = async () => {
    error.hidden = true;
    choose.disabled = skip.disabled = true;
    try {
      if (await save()) dialog.close();
    } catch (e) {
      error.textContent = `Could not save the notebook. ${e instanceof Error ? e.message : e}`;
      error.hidden = false;
    } finally {
      choose.disabled = skip.disabled = false;
      if (dialog.open) choose.focus();
    }
  };
  dialog.onclose = () => {
    dialog.remove();
    done();
  };
  document.body.append(dialog);
  dialog.showModal();
}
