//! The worker as fleet.mjs sees it: a process that talks through stdin and stdout.
//! No relay is up, so its viewers fail and try again.

use std::io::{BufRead, BufReader, Lines, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

struct Worker {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: Lines<BufReader<ChildStdout>>,
}

impl Worker {
    fn new(viewers: usize) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_switch-tv-load-viewer"))
            .arg("worker")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let stdin = child.stdin.take();
        let lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let mut worker = Self {
            child,
            stdin,
            lines,
        };
        assert!(worker.read()["hello"]["cpus"].as_u64().unwrap() > 0);
        // Nothing listens on port 1.
        worker.send(json!({ "plan": {
            "targets": [
                { "tier": "moq", "url": "http://127.0.0.1:1", "stream": "a.hang", "group": 0 },
                { "tier": "hls", "url": "http://127.0.0.1:1/a.hang/index.m3u8", "stream": "a.hang", "group": 1 },
            ],
            "viewers": (0..viewers).map(|i| i % 2).collect::<Vec<_>>(),
            "perSocket": 100, "moqBufferMs": 300, "hlsBufferMs": 1000, "giveUpMs": 5000, "retryMs": 100,
        }}));
        worker
    }

    fn send(&mut self, line: Value) {
        writeln!(self.stdin.as_mut().unwrap(), "{line}").unwrap();
    }

    fn start(&mut self, lasts: Duration) {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
        let (now, until) = (now.as_millis() as u64, (now + lasts).as_millis() as u64);
        self.send(json!({ "start": { "at": now, "rampMs": 0, "from": now, "until": until } }));
    }

    fn read(&mut self) -> Value {
        serde_json::from_str(&self.lines.next().unwrap().unwrap()).unwrap()
    }

    fn last_report(&mut self) -> Value {
        loop {
            let line = self.read();
            if line["done"] == true {
                return line;
            }
        }
    }
}

#[test]
fn reports_viewers_that_never_get_media() {
    let mut worker = Worker::new(4);
    worker.send(json!({ "ping": 7 }));
    assert_eq!(worker.read()["pong"], 7);
    worker.start(Duration::from_secs(1));
    let report = worker.last_report();
    for group in report["groups"].as_array().unwrap() {
        assert_eq!((&group["asked"], &group["started"]), (&json!(2), &json!(0)));
        assert!(group["rejoins"].as_u64().unwrap() > 2);
        assert!(!group["errors"].as_object().unwrap().is_empty());
    }
    assert!(worker.child.wait().unwrap().success());
}

#[test]
fn stops_when_the_coordinator_is_gone() {
    // With viewers, and without any, as when only the machine's clock is read.
    for viewers in [2, 0] {
        let mut worker = Worker::new(viewers);
        worker.start(Duration::from_secs(600));
        worker.read();
        let gone = Instant::now();
        worker.stdin = None;
        worker.last_report();
        assert!(worker.child.wait().unwrap().success());
        assert!(gone.elapsed() < Duration::from_secs(10));
    }
}
