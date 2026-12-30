//! Loopback HTTP adapters for the queue and the local browser helper.

use crate::{
    engine::Result,
    queue::{Conflict, Lease, Queue},
};
use serde_json::{Value, json};
use std::{
    fs::File,
    io::{self, Read, Write},
    net::Ipv4Addr,
    path::Path,
    thread,
};
use tiny_http::{Header, Method, Request, Response, Server, StatusCode};

const MAX_JSON: usize = 2 * 1024 * 1024;
const CSP: &str = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'";

pub fn serve(queue: Queue, static_dir: &Path, port: u16) -> Result<()> {
    let static_dir = static_dir.canonicalize()?;
    if !static_dir.join("queue.html").is_file() {
        return Err("The browser demo must be built before starting the queue".into());
    }
    let server = Server::http((Ipv4Addr::LOCALHOST, port))?;
    let address = server
        .server_addr()
        .to_ip()
        .ok_or("Expected a loopback HTTP address")?
        .to_string();
    let origin = format!("http://{address}");
    println!("{origin}");
    io::stdout().flush()?;

    thread::scope(|scope| {
        for _ in 0..8 {
            scope.spawn(|| {
                for request in server.incoming_requests() {
                    route(request, &queue, &static_dir, &address, &origin);
                }
            });
        }
    });
    Ok(())
}

fn route(mut request: Request, queue: &Queue, static_dir: &Path, address: &str, origin: &str) {
    if request.method() == &Method::Head {
        reply_json(request, 405, json!({"error":"Method not allowed"}));
        return;
    }
    if header(&request, "Host") != Ok(Some(address))
        || !header(&request, "Origin").is_ok_and(|value| value.is_none_or(|value| value == origin))
    {
        reply_json(request, 403, json!({"error":"Origin or Host rejected"}));
        return;
    }

    match request.method() {
        &Method::Get if request.url() == "/api/status" => match queue.status() {
            Ok(status) => reply_json(request, 200, json!(status)),
            Err(_) => reply_json(request, 500, json!({"error":"Queue unavailable"})),
        },
        &Method::Get => serve_asset(request, static_dir),
        &Method::Post => {
            let result =
                read_json(&mut request).and_then(|payload| post(queue, request.url(), payload));
            match result {
                Ok(Reply::Json(value)) => reply_json(request, 200, value),
                Ok(Reply::Pcm(bytes)) => {
                    let _ = request.respond(headers(
                        Response::from_data(bytes),
                        "application/octet-stream",
                    ));
                }
                Ok(Reply::Missing) => reply_json(request, 404, json!({"error":"Not found"})),
                Err(error) if error.is::<Conflict>() => {
                    reply_json(request, 409, json!({"error":"Lease expired or replaced"}))
                }
                Err(error) if error.is::<rusqlite::Error>() => {
                    reply_json(request, 500, json!({"error":"Queue unavailable"}))
                }
                Err(_) => reply_json(request, 400, json!({"error":"Invalid request"})),
            }
        }
        _ => reply_json(request, 405, json!({"error":"Method not allowed"})),
    }
}

fn header<'a>(
    request: &'a Request,
    name: &'static str,
) -> std::result::Result<Option<&'a str>, ()> {
    let mut values = request
        .headers()
        .iter()
        .filter(|header| header.field.equiv(name));
    let first = values.next().map(|header| header.value.as_str());
    if values.next().is_some() {
        Err(())
    } else {
        Ok(first)
    }
}

fn read_json(request: &mut Request) -> Result<Value> {
    let content_type = header(request, "Content-Type")
        .ok()
        .flatten()
        .and_then(|value| value.split(';').next())
        .map(str::trim);
    let length = request
        .body_length()
        .filter(|length| (1..=MAX_JSON).contains(length));
    if content_type.is_none_or(|value| !value.eq_ignore_ascii_case("application/json"))
        || length.is_none()
    {
        return Err("Bounded application/json required".into());
    }
    let mut bytes = Vec::new();
    request
        .as_reader()
        .take(MAX_JSON as u64 + 1)
        .read_to_end(&mut bytes)?;
    if Some(bytes.len()) != length {
        return Err("Incomplete request body".into());
    }
    let payload: Value = serde_json::from_slice(&bytes)?;
    if !payload.is_object() {
        return Err("Expected a JSON object".into());
    }
    Ok(payload)
}

enum Reply {
    Json(Value),
    Pcm(Vec<u8>),
    Missing,
}

fn post(queue: &Queue, route: &str, payload: Value) -> Result<Reply> {
    match route {
        "/api/claim" => {
            let executor = payload["executor"].as_str().ok_or("Missing executor")?;
            Ok(Reply::Json(json!({"task":queue.claim(executor)?})))
        }
        "/api/audio" => Ok(Reply::Pcm(
            queue.audio(&serde_json::from_value::<Lease>(payload)?)?,
        )),
        "/api/renew" => {
            queue.renew(&serde_json::from_value::<Lease>(payload)?)?;
            Ok(Reply::Json(json!({"ok":true})))
        }
        "/api/complete" => {
            let mut payload = payload;
            let result = payload["result"].take();
            queue.complete(&serde_json::from_value::<Lease>(payload)?, &result)?;
            Ok(Reply::Json(json!({"ok":true})))
        }
        _ => Ok(Reply::Missing),
    }
}

fn serve_asset(request: Request, root: &Path) {
    let name = match request.url().split('?').next().unwrap_or_default() {
        "/" => "queue.html",
        "/queue-helper.mjs" => "queue-helper.mjs",
        "/speech-client.mjs" => "speech-client.mjs",
        "/speech-worker.mjs" => "speech-worker.mjs",
        "/core.mjs" => "core.mjs",
        "/audiobook.mjs" => "audiobook.mjs",
        "/model-manifest.mjs" => "model-manifest.mjs",
        "/wasm-manifest.mjs" => "wasm-manifest.mjs",
        "/style.css" => "style.css",
        "/assets/cvit-speech.wasm" => "assets/cvit-speech.wasm",
        "/assets/en-ru-uk.tzf.gz" => "assets/en-ru-uk.tzf.gz",
        "/assets/silero_vad.onnx.gz" => "assets/silero_vad.onnx.gz",
        "/COPYING" => "COPYING",
        "/THIRD_PARTY_NOTICES.txt" => "THIRD_PARTY_NOTICES.txt",
        path if path.strip_prefix("/licenses/").is_some_and(|name| {
            !name.starts_with('.')
                && !name.is_empty()
                && name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
        }) =>
        {
            &path[1..]
        }
        _ => {
            reply_json(request, 404, json!({"error":"Not found"}));
            return;
        }
    };
    let file = root
        .join(name)
        .canonicalize()
        .ok()
        .filter(|path| path.starts_with(root))
        .and_then(|path| File::open(path).ok());
    let Some(file) = file else {
        reply_json(request, 404, json!({"error":"Not found"}));
        return;
    };
    let mime = match name.rsplit('.').next() {
        Some("mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("html") => "text/html; charset=utf-8",
        Some("wasm") => "application/wasm",
        Some("txt" | "COPYING") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    };
    let _ = request.respond(headers(Response::from_file(file), mime));
}

fn reply_json(request: Request, status: u16, value: Value) {
    let response = Response::from_string(value.to_string()).with_status_code(StatusCode(status));
    let _ = request.respond(headers(response, "application/json"));
}

fn headers<R: Read>(mut response: Response<R>, mime: &str) -> Response<R> {
    for (name, value) in [
        ("Content-Type", mime),
        ("Cache-Control", "no-store"),
        ("X-Content-Type-Options", "nosniff"),
        ("Referrer-Policy", "no-referrer"),
        ("Content-Security-Policy", CSP),
    ] {
        response.add_header(Header::from_bytes(name, value).expect("static HTTP header"));
    }
    response
}
