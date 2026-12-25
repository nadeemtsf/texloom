//! Development-only subprocess used by lifecycle tests; never packaged.
use std::{io::Write, process::Command, time::{Duration, Instant}};

fn freeze() -> ! {
    loop {
        std::thread::sleep(Duration::from_secs(3600));
    }
}
/// One TeX pass whose behaviour comes from the project's fixture package.
fn compile(mode: &str) {
    let mut launches = std::fs::OpenOptions::new().create(true).append(true).open("launches").unwrap();
    launches.write_all(b".").unwrap();
    let launch = launches.metadata().unwrap().len();
    match mode {
        "freeze-first" if launch == 1 => freeze(),
        "freeze-starting" => freeze(),
        "freeze-writing" | "freeze-writing-first" if mode == "freeze-writing" || launch == 1 => {
            std::fs::write(".out/preview.aux", b"partial").unwrap();
            println!("fixture-partial-output");
            freeze();
        }
        _ => {}
    }
    std::fs::write(".out/preview.log", b"This is fixture TeX (TeX Live)\n").unwrap();
    std::fs::write(".out/preview.aux", b"complete").unwrap();
    std::fs::write(".out/preview.fls", b"INPUT main.tex\nOUTPUT .out/preview.aux\n").unwrap();
    std::fs::write(".out/preview.pdf", b"%PDF-1.7 fixture").unwrap();
    println!("fixture-pass");
}
fn main() {
    let args: Vec<_> = std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("--version") => {
            let mode = std::fs::read_to_string("compiler-fixture.sty").unwrap_or_default();
            if mode.trim().starts_with("freeze-") {
                println!("Fixture TeX (TeX Live)");
            } else if mode.trim() == "truncated" {
                let mut out = std::io::stdout().lock();
                out.write_all(b"MiKTeX fixture-first\n").unwrap();
                for _ in 0..128 {
                    out.write_all(&[b'x'; 8192]).unwrap();
                }
                out.write_all(b"\nfixture-last\n").unwrap();
            } else {
                std::fs::create_dir_all(".out").unwrap();
                std::fs::write(".out/preview.pdf", b"%PDF-untrusted-preflight-output").unwrap();
                println!("MiKTeX fixture-first\nAccess is denied.");
                for _ in 0..128 {
                    println!("Function: RegOpenKeyExW; Result: 5; synthetic initialization trace");
                }
                println!("fixture-last");
                std::process::exit(7);
            }
        }
        Some("-interaction=nonstopmode") => {
            compile(std::fs::read_to_string("compiler-fixture.sty").unwrap_or_default().trim())
        }
        Some("freeze") => {
            println!("before-freeze");
            freeze();
        }
        Some("freeze-with-stray-calls") => loop {
            // Windows makes similar calls in a process that does nothing.
            let _ = std::fs::metadata(&args[0]);
            std::thread::sleep(Duration::from_millis(500));
        },
        Some("slow") => {
            for _ in 0..50 {
                println!("page");
                std::io::stdout().flush().unwrap();
                std::thread::sleep(Duration::from_millis(100));
            }
        }
        Some("quiet") => {
            let started = Instant::now();
            while started.elapsed() < Duration::from_secs(5) {
                std::hint::spin_loop();
            }
        }
        Some("echo") => print!("{}", args.get(2).unwrap()),
        Some("flood") => {
            let mut out = std::io::stdout().lock();
            out.write_all(b"FIRST").unwrap();
            for _ in 0..512 {
                out.write_all(&[b'x'; 8192]).unwrap();
            }
            out.write_all(b"LAST").unwrap();
        }
        Some("tree") => {
            let child = Command::new(std::env::current_exe().unwrap())
                .args(["heartbeat", &args[2]])
                .spawn()
                .unwrap();
            println!("child={}", child.id());
            std::io::stdout().flush().unwrap();
            loop {
                std::thread::sleep(Duration::from_millis(20));
            }
        }
        Some("heartbeat") => loop {
            let mut file = std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&args[2])
                .unwrap();
            file.write_all(b".").unwrap();
            std::thread::sleep(Duration::from_millis(20));
        },
        _ => std::process::exit(7),
    }
}
