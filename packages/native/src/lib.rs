//! NooXCord native helpers (Windows). Loaded by the Electron main process only.
//!  * Process-loopback system audio that EXCLUDES our own process tree (CLAUDE.md §6.3, ADR 0002 / P3)
//!  * Key state polling for global push-to-talk
//! Every function returns a Result or a plain value; JS wraps calls in try/catch.

#[macro_use]
extern crate napi_derive;

use napi::bindgen_prelude::*;

#[napi(object)]
pub struct LoopbackInfo {
    pub sample_rate: u32,
    pub channels: u32,
}

#[cfg(windows)]
mod loopback {
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc;
    use std::sync::{Arc, Mutex};
    use std::thread::JoinHandle;
    use wasapi::*;

    pub const RATE: usize = 48000;
    pub const CHANNELS: usize = 2;
    const MAX_BUFFERED: usize = RATE * CHANNELS; // 1 s

    pub struct Capture {
        pub stop: Arc<AtomicBool>,
        pub buf: Arc<Mutex<VecDeque<f32>>>,
        pub thread: Option<JoinHandle<()>>,
    }

    pub static CURRENT: Mutex<Option<Capture>> = Mutex::new(None);

    fn run(pid: u32, stop: Arc<AtomicBool>, buf: Arc<Mutex<VecDeque<f32>>>, ready: mpsc::Sender<Result<(), String>>) {
        let res = (|| -> Result<(), Box<dyn std::error::Error>> {
            initialize_mta().ok()?;
            let fmt = WaveFormat::new(32, 32, &SampleType::Float, RATE, CHANNELS, None);
            let align = fmt.get_blockalign() as usize;
            // include_tree = false -> PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE
            let mut client = AudioClient::new_application_loopback_client(pid, false)?;
            client.initialize_client(&fmt, &Direction::Capture, &StreamMode::EventsShared { autoconvert: true, buffer_duration_hns: 0 })?;
            let ev = client.set_get_eventhandle()?;
            let cap = client.get_audiocaptureclient()?;
            client.start_stream()?;
            let _ = ready.send(Ok(()));
            let mut raw: VecDeque<u8> = VecDeque::new();
            while !stop.load(Ordering::Relaxed) {
                while cap.get_next_packet_size()?.unwrap_or(0) > 0 {
                    cap.read_from_device_to_deque(&mut raw)?;
                }
                let samples = (raw.len() / align) * CHANNELS;
                if samples > 0 {
                    let bytes: Vec<u8> = raw.drain(..samples * 4).collect();
                    let mut out = buf.lock().unwrap();
                    out.extend(bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])));
                    let excess = out.len().saturating_sub(MAX_BUFFERED);
                    out.drain(..excess);
                }
                let _ = ev.wait_for_event(100);
            }
            client.stop_stream()?;
            Ok(())
        })();
        if let Err(e) = res {
            let _ = ready.send(Err(e.to_string()));
        }
    }

    pub fn start(pid: u32) -> Result<(), String> {
        stop();
        let stop_flag = Arc::new(AtomicBool::new(false));
        let buf = Arc::new(Mutex::new(VecDeque::with_capacity(MAX_BUFFERED)));
        let (tx, rx) = mpsc::channel();
        let (s2, b2) = (stop_flag.clone(), buf.clone());
        let thread = std::thread::Builder::new()
            .name("nx-loopback".into())
            .spawn(move || run(pid, s2, b2, tx))
            .map_err(|e| e.to_string())?;
        match rx.recv_timeout(std::time::Duration::from_secs(5)) {
            Ok(Ok(())) => {
                *CURRENT.lock().unwrap() = Some(Capture { stop: stop_flag, buf, thread: Some(thread) });
                Ok(())
            }
            Ok(Err(e)) => Err(e),
            Err(_) => {
                stop_flag.store(true, Ordering::Relaxed);
                Err("loopback start timed out".into())
            }
        }
    }

    /// Moves up to `out.len()` captured samples into `out`; returns how many.
    pub fn read_into(out: &mut [f32]) -> usize {
        let guard = CURRENT.lock().unwrap();
        match guard.as_ref() {
            Some(c) => {
                let mut buf = c.buf.lock().unwrap();
                let n = out.len().min(buf.len());
                for (dst, src) in out.iter_mut().zip(buf.drain(..n)) {
                    *dst = src;
                }
                n
            }
            None => 0,
        }
    }

    pub fn stop() {
        let cur = CURRENT.lock().unwrap().take();
        if let Some(mut c) = cur {
            c.stop.store(true, Ordering::Relaxed);
            if let Some(t) = c.thread.take() {
                let _ = t.join();
            }
        }
    }
}

/// Start capturing system audio, excluding the process tree of `exclude_pid`.
#[napi]
pub fn loopback_start(exclude_pid: u32) -> Result<LoopbackInfo> {
    #[cfg(windows)]
    {
        loopback::start(exclude_pid).map_err(Error::from_reason)?;
        Ok(LoopbackInfo { sample_rate: loopback::RATE as u32, channels: loopback::CHANNELS as u32 })
    }
    #[cfg(not(windows))]
    {
        let _ = exclude_pid;
        Err(Error::from_reason("not supported on this platform"))
    }
}

/// Drain captured interleaved float32 PCM into `out`; returns the number of samples written.
///
/// The caller owns the array on purpose. Returning a new one from a Vec leaked every block:
/// Electron forbids external ArrayBuffers, and napi 2's copying fallback never frees the original
/// (384 KB/s while a stream carried system audio: gigabytes in the main process within hours).
#[napi]
pub fn loopback_read_into(mut out: Float32Array) -> u32 {
    #[cfg(windows)]
    {
        loopback::read_into(&mut out) as u32
    }
    #[cfg(not(windows))]
    {
        let _ = &mut out;
        0
    }
}

#[napi]
pub fn loopback_stop() {
    #[cfg(windows)]
    loopback::stop();
}

/// Is the virtual key currently held down (anywhere in the system)?
#[napi]
pub fn key_down(vk: u32) -> bool {
    #[cfg(windows)]
    unsafe {
        (windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState(vk as i32) as u16 & 0x8000) != 0
    }
    #[cfg(not(windows))]
    {
        let _ = vk;
        false
    }
}

/// Exclusive (D3D) fullscreen app in the foreground? Our overlay cannot draw over those
/// (CLAUDE.md §8): the app then suggests borderless mode. Uses SHQueryUserNotificationState.
#[napi]
pub fn exclusive_fullscreen() -> bool {
    #[cfg(windows)]
    unsafe {
        let mut state: i32 = 0;
        // QUNS_RUNNING_D3D_FULL_SCREEN = 3
        windows_sys::Win32::UI::Shell::SHQueryUserNotificationState(&mut state) >= 0 && state == 3
    }
    #[cfg(not(windows))]
    {
        false
    }
}

// ---------- remote control ----------

#[cfg(windows)]
mod input;

#[napi(object)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// Move the cursor to physical virtual-desktop coordinates.
#[napi]
pub fn input_move(x: i32, y: i32) -> bool {
    #[cfg(windows)]
    {
        input::move_to(x, y)
    }
    #[cfg(not(windows))]
    {
        let _ = (x, y);
        false
    }
}

/// Mouse button (0 left, 1 middle, 2 right, 3 back, 4 forward).
#[napi]
pub fn input_button(button: u32, down: bool) -> bool {
    #[cfg(windows)]
    {
        input::button(button, down)
    }
    #[cfg(not(windows))]
    {
        let _ = (button, down);
        false
    }
}

/// Wheel in WHEEL_DELTA units (positive dy = up, positive dx = right).
#[napi]
pub fn input_wheel(dx: i32, dy: i32) -> bool {
    #[cfg(windows)]
    {
        input::wheel(dx, dy)
    }
    #[cfg(not(windows))]
    {
        let _ = (dx, dy);
        false
    }
}

/// Key press/release by Windows virtual-key code.
#[napi]
pub fn input_key(vk: u32, down: bool) -> bool {
    #[cfg(windows)]
    {
        input::key(vk, down)
    }
    #[cfg(not(windows))]
    {
        let _ = (vk, down);
        false
    }
}

/// Start watching for the local user's own (physical) keyboard/mouse input.
#[napi]
pub fn input_guard_start() -> Result<()> {
    #[cfg(windows)]
    {
        input::guard_start().map_err(Error::from_reason)
    }
    #[cfg(not(windows))]
    {
        Err(Error::from_reason("not supported on this platform"))
    }
}

#[napi]
pub fn input_guard_stop() {
    #[cfg(windows)]
    input::guard_stop();
}

/// Milliseconds since the last physical input (huge when none was seen yet).
#[napi]
pub fn physical_idle_ms() -> f64 {
    #[cfg(windows)]
    {
        input::idle_ms()
    }
    #[cfg(not(windows))]
    {
        f64::MAX
    }
}

/// Window bounds in physical pixels; null when the window is gone or minimised.
#[napi]
pub fn window_rect(hwnd: i64) -> Option<Rect> {
    #[cfg(windows)]
    {
        input::window_rect(hwnd).map(|(x, y, width, height)| Rect { x, y, width, height })
    }
    #[cfg(not(windows))]
    {
        let _ = hwnd;
        None
    }
}

/// Foreground window handle (0 when none); keys reach a shared window only while it has focus.
#[napi]
pub fn foreground_window() -> i64 {
    #[cfg(windows)]
    {
        input::foreground()
    }
    #[cfg(not(windows))]
    {
        0
    }
}
