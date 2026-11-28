use std::{ptr::null_mut, sync::{Mutex, mpsc}, thread};
use windows_sys::Win32::{Foundation::*, Graphics::Gdi::*, System::LibraryLoader::GetModuleHandleW, UI::WindowsAndMessaging::*};

pub struct Splash(Mutex<Option<isize>>);

fn wide(text: &str) -> Vec<u16> { text.encode_utf16().chain(Some(0)).collect() }

impl Splash {
    pub fn start(project: bool) -> Self {
        let (send, receive) = mpsc::channel();
        thread::spawn(move || unsafe {
            let instance = GetModuleHandleW(null_mut());
            let class = wide("ResourcePackStartup");
            let icon = LoadIconW(instance, IDI_APPLICATION);
            let background = CreateSolidBrush(0x00333b19);
            let descriptor = WNDCLASSW { lpfnWndProc: Some(messages), hInstance: instance, hIcon: icon, hCursor: LoadCursorW(null_mut(), IDC_ARROW), hbrBackground: background, lpszClassName: class.as_ptr(), ..Default::default() };
            if RegisterClassW(&descriptor) == 0 { return; }
            let title = if project { "正在打开项目…" } else { "正在打开资源包工作台…" };
            let window = CreateWindowExW(WS_EX_TOOLWINDOW, class.as_ptr(), wide(title).as_ptr(), WS_POPUP | WS_BORDER, (GetSystemMetrics(SM_CXSCREEN)-420)/2, (GetSystemMetrics(SM_CYSCREEN)-144)/2, 420, 144, null_mut(), null_mut(), instance, null_mut());
            if !window.is_null() {
                SetWindowLongPtrW(window, GWLP_USERDATA, project as isize);
                ShowWindow(window, SW_SHOWNOACTIVATE);
                UpdateWindow(window);
                let _ = send.send(window as isize);
                let mut message = MSG::default();
                while GetMessageW(&mut message, null_mut(), 0, 0) > 0 { TranslateMessage(&message); DispatchMessageW(&message); }
            }
            UnregisterClassW(class.as_ptr(), instance);
            DeleteObject(background);
        });
        Self(Mutex::new(receive.recv().ok()))
    }

    pub fn close(&self) {
        if let Some(window) = self.0.lock().unwrap().take() { unsafe { PostMessageW(window as HWND, WM_CLOSE, 0, 0); } }
    }

    pub fn pending(&self) -> bool { self.0.lock().unwrap().is_some() }

    pub fn front(&self) {
        if let Some(window) = *self.0.lock().unwrap() { unsafe { SetWindowPos(window as HWND, HWND_TOP, 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOSIZE | SWP_NOMOVE | SWP_ASYNCWINDOWPOS); } }
    }
}

unsafe extern "system" fn messages(window: HWND, message: u32, word: WPARAM, long: LPARAM) -> LRESULT {
    match message {
        WM_PAINT => {
            let mut paint = PAINTSTRUCT::default();
            let canvas = BeginPaint(window, &mut paint);
            let icon = LoadIconW(GetModuleHandleW(null_mut()), IDI_APPLICATION);
            DrawIconEx(canvas, 30, 47, icon, 48, 48, 0, null_mut(), DI_NORMAL);
            SetBkMode(canvas, TRANSPARENT as i32);
            let status = if GetWindowLongPtrW(window, GWLP_USERDATA) != 0 { "正在打开项目…" } else { "正在打开工作台…" };
            for (text, size, top, color) in [("资源包工作台", 26, 34, 0x00eaf9f6), (status, 16, 83, 0x00cfe8d7)] {
                let font = CreateFontW(-size, 0, 0, 0, 400, 0, 0, 0, DEFAULT_CHARSET as u32, 0, 0, CLEARTYPE_QUALITY as u32, 0, wide("Microsoft YaHei UI").as_ptr());
                let previous = SelectObject(canvas, font);
                SetTextColor(canvas, color);
                let label = wide(text);
                TextOutW(canvas, 100, top, label.as_ptr(), label.len() as i32 - 1);
                SelectObject(canvas, previous); DeleteObject(font);
            }
            EndPaint(window, &paint); 0
        }
        WM_DESTROY => { PostQuitMessage(0); 0 }
        _ => DefWindowProcW(window, message, word, long),
    }
}
