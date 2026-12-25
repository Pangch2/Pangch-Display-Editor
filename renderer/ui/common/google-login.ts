import type { DriveState } from '../../save/google-drive';

/** One button that logs in to Google, cancels a login waiting in the browser, or logs out. */
export function initGoogleLogin(button: HTMLButtonElement, setBusy: (message: string) => void, render: (state: DriveState) => void,
  projectId: () => string | undefined = () => undefined) {
  let loggingIn = false;
  let loggedIn = false;
  const run = async (message: string, request: (api: IpcApi['googleDrive']) => Promise<DriveState>) => {
    setBusy(message);
    button.disabled = !loggingIn;
    const api = window.ipcApi.googleDrive;
    // A page reloaded during development can still have the preload from before this feature.
    const state = api ? await request(api) : { success: false, error: '구글 로그인을 사용하려면 PDE를 다시 시작해 주세요.' };
    loggingIn = false;
    loggedIn = !!state.email;
    button.textContent = loggedIn ? '로그아웃' : '구글 로그인';
    button.disabled = false;
    render(state);
  };
  button.onclick = () => {
    if (loggingIn) {
      button.disabled = true;
      void window.ipcApi.googleDrive.cancelLogin();
    } else if (loggedIn) void run('로그아웃하는 중…', api => api.logout());
    else {
      loggingIn = true;
      button.textContent = '로그인 취소';
      void run('브라우저에서 구글 로그인을 완료해 주세요. 3분이 지나면 취소됩니다.', api => api.login(projectId() ?? ''));
    }
  };
  return {
    refresh: async () => { if (!loggingIn) await run('불러오는 중…', api => api.state(projectId() ?? '')); },
    cancel: () => { if (loggingIn) void window.ipcApi.googleDrive.cancelLogin(); }
  };
}
