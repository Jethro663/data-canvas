//! In the desktop app only its own window can start a build: the page's token,
//! which any program on the computer can ask for, is not enough.

use jdc_core::server::{Options, Service};
use serde_json::{Value, json};

#[tokio::test(flavor = "multi_thread")]
async fn a_build_needs_the_key_of_the_window() {
    let dir = std::env::temp_dir().join(format!("jdc-key-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    // SAFETY: no other thread of this test program reads the environment yet.
    unsafe { std::env::set_var("JDC_RUNTIME_DIR", &dir) };
    let options = Options { port: 0, assets: |_| None, state_dir: dir.clone(), cli: "jdc".into(), window: None, window_key: Some("the-key".into()) };
    let service = Service::start(options).await.unwrap();
    let url = service.url();
    let answers = tokio::task::spawn_blocking(move || {
        let agent: ureq::Agent = ureq::Agent::config_builder().proxy(None).http_status_as_error(false).build().into();
        let read = |text: String| serde_json::from_str::<Value>(&text).unwrap();
        let session = read(agent.get(format!("{url}api/session")).call().unwrap().body_mut().read_to_string().unwrap());
        let token = session["token"].as_str().unwrap().to_string();
        ["", "wrong", "the-key"].map(|key| {
            let mut answer = agent.post(format!("{url}api/build/start")).header("X-JDC-Token", &token).header("X-JDC-Window", key).send(json!({ "plan": "x", "agent": "claude" }).to_string()).unwrap();
            read(answer.body_mut().read_to_string().unwrap())["error"]["code"].clone()
        })
    })
    .await
    .unwrap();
    service.stop();
    let _ = std::fs::remove_dir_all(&dir);
    // With the key it gets as far as looking for the plan.
    assert_eq!(answers, ["PERMISSION_DENIED", "PERMISSION_DENIED", "NOT_NOW"]);
}
