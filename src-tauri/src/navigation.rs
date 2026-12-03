use super::{body_operation, checked_reply, host_operation, same_host, Collector, IdentityFailure, Request, PROBE_TIMEOUT};
use crate::collectors::SessionTitles;
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::Path, time::{Duration, Instant}};

const TITLE_TIMEOUT: Duration = Duration::from_millis(520);
const CANDIDATE_TIMEOUT: Duration = Duration::from_millis(1350);
const RETRY_TITLE: Duration = Duration::from_millis(900);

struct Candidate {
    title: String,
    id: String,
    epoch: u64,
}

struct Window {
    request: Request,
    next_title: Option<Instant>,
    pending: Option<String>,
    awaiting_body: Option<(String, String)>,
    extended: Option<Candidate>,
}

impl Window {
    fn new(request: &Request) -> Self {
        Self { request: request.clone(), next_title: Some(Instant::now()), pending: None, awaiting_body: None, extended: None }
    }

    fn same_request(&self, current: &Request) -> bool {
        same_host(&self.request.host, &current.host)
            && self.request.binding_generation == current.binding_generation
            && self.request.revision == current.revision && current.pin.is_none()
    }

    fn title_due(&self) -> bool {
        self.next_title.is_some_and(|when| Instant::now() >= when)
    }

    fn find_title(&mut self, titles: &mut SessionTitles, send: &mut impl FnMut(Value, Duration) -> Result<Value, IdentityFailure>)
        -> Result<Option<(String, String)>, IdentityFailure>
    {
        self.next_title = Some(Instant::now() + RETRY_TITLE);
        self.pending = None;
        self.extended = None;
        let reply = checked_reply(send, host_operation(&self.request, "navHint"), TITLE_TIMEOUT)?;
        let title = reply["title"].as_str().filter(|s| !s.trim().is_empty() && s.encode_utf16().count() <= 512 && !s.chars().any(char::is_control));
        if title.is_some_and(|current| self.awaiting_body.as_ref().is_some_and(|(prior,_)| prior != current)) {
            self.awaiting_body = None;
        }
        Ok(title.and_then(|s| titles.lookup(s).map(|id| (s.to_owned(), id))))
    }

    fn check_candidate(&mut self, candidate: Candidate, continued: bool, index: u64, collector: &Collector,
        titles: &mut SessionTitles, send: &mut impl FnMut(Value, Duration) -> Result<Value, IdentityFailure>) -> Result<Value, IdentityFailure>
    {
        let mut packet = body_operation(&self.request, index);
        packet["candidateTitle"] = json!(&candidate.title);
        packet["candidateThreadId"] = json!(&candidate.id);
        if continued {
            packet["continueCandidate"] = json!(true);
        } else {
            packet["candidateMessages"] = json!(collector.candidate_messages(&candidate.id));
        }
        let reply = checked_reply(send, packet, CANDIDATE_TIMEOUT)?;
        if reply["status"] != "bound" {
            self.awaiting_body = Some((candidate.title, candidate.id));
            if continued || reply["reason"] == "navigation-changed" {
                self.next_title = Some(Instant::now());
            }
            if reply["reason"] == "no-match" { return Ok(unconfirmed("candidate-body-pending")); }
            return Ok(reply);
        }
        if reply["threadId"].as_str() != Some(candidate.id.as_str())
            || titles.lookup(&candidate.title).as_deref() != Some(candidate.id.as_str())
            || !collector.candidate_current(&candidate.id, candidate.epoch) {
            self.awaiting_body = Some((candidate.title, candidate.id));
            self.next_title = Some(Instant::now());
            return Ok(unconfirmed("navigation-changed"));
        }
        self.next_title = None;
        self.awaiting_body = None;
        if reply["extended"] == true {
            self.extended = Some(candidate);
        }
        Ok(reply)
    }

    fn try_title(&mut self, index: u64, collector: &mut Collector, titles: &mut SessionTitles,
        send: &mut impl FnMut(Value, Duration) -> Result<Value, IdentityFailure>) -> Result<Option<Value>, IdentityFailure>
    {
        let Some((title, id)) = self.find_title(titles, send)? else { return Ok(None); };
        if !collector.live_can_bind(&id) {
            return if collector.prioritize_candidate(&id) {
                self.pending = Some(id);
                Ok(Some(unconfirmed("candidate-record-pending")))
            } else { self.awaiting_body = None; Ok(None) };
        }
        let epoch = collector.session(&id).expect("ready candidate").fingerprint_epoch;
        self.check_candidate(Candidate { title, id, epoch }, false, index, collector, titles, send).map(Some)
    }

    fn probe(&mut self, index: u64, collector: &mut Collector, titles: &mut SessionTitles,
        send: &mut impl FnMut(Value, Duration) -> Result<Value, IdentityFailure>) -> Result<Value, IdentityFailure>
    {
        if let Some(candidate) = self.extended.take() {
            if collector.session(&candidate.id).is_some_and(|s| s.fingerprint_epoch == candidate.epoch)
                && collector.live_can_bind(&candidate.id)
                && titles.lookup(&candidate.title).as_deref() == Some(candidate.id.as_str()) {
                return self.check_candidate(candidate, true, index, collector, titles, send);
            }
            self.next_title = Some(Instant::now());
        }
        if let Some(id) = &self.pending {
            if collector.live_can_bind(id) {
                self.next_title = Some(Instant::now());
            } else if !self.title_due() && collector.prioritize_candidate(id) {
                return Ok(unconfirmed("candidate-record-pending"));
            } else {
                self.pending = None;
            }
        }
        if self.title_due() {
            if let Some(reply) = self.try_title(index, collector, titles, send)? { return Ok(reply); }
        }
        let reply = checked_reply(send, body_operation(&self.request, index), PROBE_TIMEOUT)?;
        if reply["status"] == "bound" {
            if let Some((_, id)) = &self.awaiting_body {
                if reply["threadId"].as_str() != Some(id.as_str()) {
                    return Ok(unconfirmed("candidate-body-mismatch"));
                }
            }
            self.next_title = None;
            self.awaiting_body = None;
        } else if self.next_title.is_none() && matches!(reply["reason"].as_str(), Some("no-match" | "ambiguous")) {
            // A chat can change inside the same top-level window before its event arrives.
            if let Some(fresh) = self.try_title(index, collector, titles, send)? { return Ok(fresh); }
        } else if self.next_title.is_none() {
            self.next_title = Some(Instant::now());
        }
        Ok(reply)
    }
}

fn unconfirmed(reason: &str) -> Value {
    json!({"status":"unknown", "reason":reason})
}

pub(super) struct Navigation {
    titles: SessionTitles,
    windows: BTreeMap<String, Window>,
}

impl Navigation {
    pub(super) fn new(root: &Path) -> Self {
        Self { titles: SessionTitles::new(root), windows: BTreeMap::new() }
    }

    pub(super) fn retain(&mut self, requests: &[Request]) {
        self.windows.retain(|_, window| requests.iter().any(|r| window.same_request(r)));
        if requests.iter().all(|r| r.pin.is_some()) { self.titles.clear(); }
    }

    fn parts(&mut self, request: &Request) -> (&mut Window, &mut SessionTitles) {
        let window = self.windows.entry(request.host.alias.clone()).or_insert_with(|| Window::new(request));
        if !window.same_request(request) { *window = Window::new(request); }
        (window, &mut self.titles)
    }

    pub(super) fn prioritize(&mut self, request: &Request, collector: &mut Collector,
        send: &mut impl FnMut(Value, Duration) -> Result<Value, IdentityFailure>) -> Result<(), IdentityFailure>
    {
        let (window, titles) = self.parts(request);
        if window.title_due() {
            window.pending = window.find_title(titles, send)?.map(|(_, id)| id);
        }
        if let Some(id) = &window.pending { collector.prioritize_candidate(id); }
        Ok(())
    }

    pub(super) fn probe(&mut self, request: &Request, collector: &mut Collector, index: u64,
        send: &mut impl FnMut(Value, Duration) -> Result<Value, IdentityFailure>) -> Result<Value, IdentityFailure>
    {
        let (window, titles) = self.parts(request);
        window.probe(index, collector, titles, send)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::HostTarget;
    use std::{fs, path::PathBuf};

    const A: &str = "11111111-1111-4111-8111-111111111111";
    const B: &str = "22222222-2222-4222-8222-222222222222";
    const TITLE: &str = "Synthetic orchard survey";
    const OLDER: &str = "The east orchard has two independent dated surveys for comparison.";

    struct Files(PathBuf);

    impl Files {
        fn new(case: &str) -> Self {
            let root = crate::runtime_root().join(format!("fixture-navigation-{case}-{}-{}",std::process::id(),crate::collectors::unix_millis()));
            crate::no_reparse(&root).unwrap();
            fs::create_dir(&root).unwrap();
            fs::create_dir(root.join("sessions")).unwrap();
            let mut entries = vec![json!({"type":"session_meta","payload":{"id":A}})];
            for turn in 0..14 {
                let text = if turn == 2 { OLDER.to_owned() } else { format!("Orchard measurement number {turn}.") };
                entries.push(json!({"type":"event_msg","payload":{"type":"task_started"}}));
                entries.push(json!({"type":"response_item","payload":{"type":"message","role":"assistant","phase":"final_answer",
                    "content":[{"type":"output_text","text":text}]}}));
            }
            let file = root.join("sessions").join(format!("rollout-2026-01-01T00-00-00-{A}.jsonl"));
            let content: String = entries.into_iter().map(|row| format!("{row}\n")).collect();
            fs::write(file, content).unwrap();
            Self(root)
        }

        fn titles(&self, rows: &[(&str,&str)]) {
            let data: String = rows.iter().map(|(id,title)| format!("{}\n",json!({"id":id,"thread_name":title,"updated_at":"2026-01-01T00:00:00Z"}))).collect();
            fs::write(self.0.join("session_index.jsonl"), data).unwrap();
        }

        fn open(&self) -> Collector {
            let mut collector = Collector::open_live(self.0.clone()).unwrap();
            collector.refresh().unwrap();
            assert!(collector.active_coverage_complete());
            collector
        }
    }

    impl Drop for Files {
        fn drop(&mut self) {
            crate::no_reparse(&self.0).unwrap();
            assert_eq!(self.0.parent(), Some(crate::runtime_root()));
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    fn request(generation: u64) -> Request {
        Request { host: HostTarget { alias:"A".into(), hwnd:4, pid:10, process_start_file_time:100, window_generation:1 },
            binding_generation:generation, revision:generation, pin:None }
    }

    #[test]
    fn older_messages_are_requested_once_then_rechecked_without_resending_text() {
        let files = Files::new("continue");
        files.titles(&[(A,TITLE)]);
        let mut collector = files.open();
        assert!(!collector.session(A).unwrap().messages.iter().any(|m| m.text == OLDER));
        let mut navigation = Navigation::new(&files.0);
        let mut calls = Vec::new();
        for generation in [1, 1, 2] {
            let reply = navigation.probe(&request(generation), &mut collector, 3, &mut |mut packet,_| {
                if packet["op"] == "navHint" {
                    calls.push("title");
                    packet["title"] = json!(TITLE);
                } else {
                    assert_eq!(packet["candidateThreadId"], A);
                    if packet["continueCandidate"] == true {
                        calls.push("continue");
                        assert!(packet.get("candidateMessages").is_none());
                    } else {
                        calls.push("read");
                        assert!(packet["candidateMessages"].as_array().unwrap().iter().any(|m|m["text"] == OLDER));
                    }
                    packet["status"] = json!("bound");
                    packet["threadId"] = json!(A);
                    packet["extended"] = json!(true);
                }
                Ok(packet)
            }).ok().unwrap();
            assert_eq!(reply["threadId"], A);
        }
        assert_eq!(calls, ["title","read","continue","title","read"]);
        navigation.retain(&[]);
        assert!(navigation.windows.is_empty());
    }

    #[test]
    fn missing_duplicate_or_unavailable_titles_use_the_ordinary_body_probe() {
        let files = Files::new("fallback");
        let mut collector = files.open();
        let mut navigation = Navigation::new(&files.0);
        for (i, rows) in [vec![],vec![(A,TITLE),(B,TITLE)],vec![(B,TITLE)]].iter().enumerate() {
            files.titles(rows);
            let mut calls = 0;
            let reply = navigation.probe(&request(i as u64+1), &mut collector, 5, &mut |mut packet,_| {
                calls += 1;
                if packet["op"] == "navHint" { packet["title"] = json!(TITLE); }
                else {
                    assert!(packet.get("candidateThreadId").is_none());
                    packet["reason"] = json!("no-match");
                }
                Ok(packet)
            }).ok().unwrap();
            assert_eq!(calls, 2);
            assert_eq!(reply["reason"], "no-match");
        }
    }

    #[test]
    fn a_rename_crossed_reply_or_other_threads_body_cannot_publish_targeted_usage() {
        let files = Files::new("race");
        let mut collector = files.open();
        let mut navigation = Navigation::new(&files.0);
        for case in 1..=3 {
            files.titles(&[(A,TITLE)]);
            let result = navigation.probe(&request(case), &mut collector, 7, &mut |mut packet,_| {
                if packet["op"] == "navHint" { packet["title"] = json!(TITLE); }
                else {
                    assert_eq!(packet["candidateThreadId"], A);
                    if case == 1 { files.titles(&[(A,"New orchard survey")]); }
                    if case == 2 { packet["windowGeneration"] = json!(8); }
                    packet["status"] = json!("bound");
                    packet["threadId"] = json!(if case == 3 {B} else {A});
                }
                Ok(packet)
            });
            if case == 2 { assert!(result.is_err()); }
            else { assert_eq!(result.ok().unwrap()["status"], "unknown"); }
        }
    }

    #[test]
    fn a_body_that_conflicts_with_the_known_title_stays_hidden_between_title_checks() {
        let files = Files::new("transition");
        files.titles(&[(A,TITLE)]);
        let mut collector = files.open();
        let mut navigation = Navigation::new(&files.0);
        let current = request(2);
        let first = navigation.probe(&current, &mut collector, 4, &mut |mut packet,_| {
            if packet["op"] == "navHint" { packet["title"] = json!(TITLE); }
            else {
                assert_eq!(packet["candidateThreadId"], A);
                packet["status"] = json!("unknown");
                packet["reason"] = json!("candidate-body-mismatch");
            }
            Ok(packet)
        }).ok().unwrap();
        assert_eq!(first["reason"], "candidate-body-mismatch");
        navigation.windows.get_mut("A").unwrap().next_title = Some(Instant::now() + RETRY_TITLE);
        let second = navigation.probe(&current, &mut collector, 4, &mut |mut packet,_| {
            assert_eq!(packet["op"], "probe");
            packet["status"] = json!("bound");
            packet["threadId"] = json!(B);
            Ok(packet)
        }).ok().unwrap();
        assert_eq!(second["reason"], "candidate-body-mismatch");
        assert!(second.get("threadId").is_none());
    }
}
