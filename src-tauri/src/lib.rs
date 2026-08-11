use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    borrow::Cow,
    collections::{BTreeMap, BTreeSet},
    ffi::OsString,
    io::{self, Write},
};
use tauri::{
    utils::assets::{AssetKey, AssetsIter, CspHash},
    Assets, Manager, Runtime,
};

const CANDIDATE_MODE_ARGUMENT: &str = "--leke-audit-embedded-assets";
const MANIFEST_FORMAT: &str = "leke-picker-dist-manifest-v1";

#[derive(Clone, Debug)]
struct ExpectedAsset {
    path: String,
    bytes: Vec<u8>,
    sha256: String,
}

impl ExpectedAsset {
    #[cfg(test)]
    fn for_test(path: &str, bytes: &[u8]) -> Self {
        Self {
            path: path.into(),
            bytes: bytes.to_vec(),
            sha256: sha256_hex(bytes),
        }
    }
}

include!(concat!(env!("OUT_DIR"), "/audited_frontend_assets.rs"));

struct EmptyAssets;

impl<R: Runtime> Assets<R> for EmptyAssets {
    fn get(&self, _key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        None
    }

    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(std::iter::empty())
    }

    fn csp_hashes(&self, _html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        Box::new(std::iter::empty())
    }
}

struct AuditedAssetProvider<R: Runtime> {
    original: Box<dyn Assets<R>>,
    assets: BTreeMap<String, Vec<u8>>,
}

impl<R: Runtime> AuditedAssetProvider<R> {
    fn new(original: Box<dyn Assets<R>>, assets: Vec<ExpectedAsset>) -> Self {
        let assets = assets
            .into_iter()
            .map(|asset| (asset.path, asset.bytes))
            .collect();
        Self { original, assets }
    }
}

impl<R: Runtime> Assets<R> for AuditedAssetProvider<R> {
    fn setup(&self, app: &tauri::App<R>) {
        self.original.setup(app);
    }

    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        self.assets
            .get(key.as_ref())
            .map(|bytes| Cow::Borrowed(bytes.as_slice()))
    }

    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(
            self.assets
                .iter()
                .map(|(path, bytes)| {
                    (Cow::Borrowed(path.as_str()), Cow::Borrowed(bytes.as_slice()))
                }),
        )
    }

    fn csp_hashes(&self, html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        self.original.csp_hashes(html_path)
    }
}

trait CandidateAssetResolver {
    fn paths(&self) -> Result<Vec<String>, String>;
    fn get(&self, path: &str) -> Option<Vec<u8>>;
}

struct TauriCandidateAssetResolver<R: Runtime> {
    resolver: tauri::AssetResolver<R>,
}

impl<R: Runtime> CandidateAssetResolver for TauriCandidateAssetResolver<R> {
    fn paths(&self) -> Result<Vec<String>, String> {
        Ok(self
            .resolver
            .iter()
            .map(|(path, _)| path.into_owned())
            .collect())
    }

    fn get(&self, path: &str) -> Option<Vec<u8>> {
        self.resolver.get(path.to_string()).map(|asset| asset.bytes)
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
struct RuntimeAssetFile {
    path: String,
    bytes: u64,
    sha256: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeAssetManifest {
    canonical_text: String,
    files: Vec<RuntimeAssetFile>,
    sha256: String,
    total_bytes: u64,
}

#[derive(Serialize)]
struct CanonicalManifestPayload<'a> {
    format: &'static str,
    files: &'a [RuntimeAssetFile],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EmbeddedAssetRecord<'a> {
    schema_version: u8,
    mode: &'static str,
    version: String,
    embedded_assets: &'a RuntimeAssetManifest,
}

fn build_runtime_asset_manifest(
    resolver: &impl CandidateAssetResolver,
    expected_assets: &[ExpectedAsset],
) -> Result<RuntimeAssetManifest, String> {
    let expected_paths = expected_assets
        .iter()
        .map(|asset| normalize_asset_key(&asset.path))
        .collect::<Result<BTreeSet<_>, _>>()?;
    if expected_paths.len() != expected_assets.len() {
        return Err("audited frontend asset list contains duplicate paths".into());
    }

    let mut runtime_paths = BTreeSet::new();
    for path in resolver.paths()? {
        let normalized = normalize_asset_key(&path)?;
        if !runtime_paths.insert(normalized) {
            return Err("runtime asset resolver returned a duplicate path".into());
        }
    }
    if runtime_paths != expected_paths {
        return Err("runtime asset path set differs from the audited frontend path set".into());
    }

    let mut files = Vec::with_capacity(expected_assets.len());
    for expected in expected_assets {
        let asset_key = normalize_asset_key(&expected.path)?;
        let bytes = resolver
            .get(&asset_key)
            .ok_or_else(|| format!("runtime asset resolver could not read {asset_key}"))?;
        let actual_sha256 = sha256_hex(&bytes);
        if bytes != expected.bytes || actual_sha256 != expected.sha256 {
            return Err(format!(
                "runtime asset bytes differ from the audited frontend asset: {asset_key}"
            ));
        }
        files.push(RuntimeAssetFile {
            path: asset_key.trim_start_matches('/').to_string(),
            bytes: u64::try_from(bytes.len()).map_err(|_| "runtime asset byte size overflow")?,
            sha256: actual_sha256,
        });
    }
    files.sort_by(|left, right| left.path.cmp(&right.path));
    let total_bytes = files.iter().try_fold(0_u64, |total, file| {
        total
            .checked_add(file.bytes)
            .ok_or("runtime asset total byte size overflow")
    })?;
    let canonical_text = format!(
        "{}\n",
        serde_json::to_string(&CanonicalManifestPayload {
            format: MANIFEST_FORMAT,
            files: &files,
        })
        .map_err(|error| format!("unable to serialize runtime asset manifest: {error}"))?
    );
    let sha256 = sha256_hex(canonical_text.as_bytes());
    Ok(RuntimeAssetManifest {
        canonical_text,
        files,
        sha256,
        total_bytes,
    })
}

fn normalize_asset_key(path: &str) -> Result<String, String> {
    if !path.starts_with('/') || path.starts_with("//") || path.contains('\\') {
        return Err(format!("runtime asset path is not canonical: {path}"));
    }
    let relative = path.trim_start_matches('/');
    if relative.is_empty()
        || relative
            .split('/')
            .any(|component| component.is_empty() || component == "." || component == "..")
    {
        return Err(format!("runtime asset path is not canonical: {path}"));
    }
    Ok(format!("/{relative}"))
}

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn candidate_mode_requested() -> Result<bool, String> {
    candidate_mode_from_arguments(std::env::args_os().skip(1))
}

fn candidate_mode_from_arguments(
    arguments: impl IntoIterator<Item = OsString>,
) -> Result<bool, String> {
    let arguments = arguments.into_iter().collect::<Vec<OsString>>();
    let candidate_argument = OsString::from(CANDIDATE_MODE_ARGUMENT);
    if arguments.first() == Some(&candidate_argument) {
        if arguments.len() == 1 {
            Ok(true)
        } else {
            Err("candidate asset audit mode accepts no additional arguments".into())
        }
    } else {
        Ok(false)
    }
}

fn build_embedded_asset_record(
    resolver: &impl CandidateAssetResolver,
    expected_assets: &[ExpectedAsset],
    version: &str,
) -> Result<String, String> {
    let manifest = build_runtime_asset_manifest(resolver, expected_assets)?;
    let record = EmbeddedAssetRecord {
        schema_version: 1,
        mode: "tauri-asset-resolver",
        version: version.to_string(),
        embedded_assets: &manifest,
    };
    Ok(format!(
        "{}\n",
        serde_json::to_string(&record)
            .map_err(|error| format!("unable to serialize embedded asset record: {error}"))?
    ))
}

fn emit_candidate_asset_record<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    let resolver = TauriCandidateAssetResolver {
        resolver: app.asset_resolver(),
    };
    let serialized = build_embedded_asset_record(
        &resolver,
        &audited_frontend_assets(),
        &app.package_info().version.to_string(),
    )?;
    let stdout = io::stdout();
    let mut handle = stdout.lock();
    handle
        .write_all(serialized.as_bytes())
        .and_then(|()| handle.flush())
        .map_err(|error| format!("unable to write embedded asset audit to stdout: {error}"))
}

fn is_allowed_app_navigation(url: &tauri::Url) -> bool {
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }

    let is_tauri_protocol = url.scheme() == "tauri"
        && url.host_str() == Some("localhost")
        && url.port().is_none();
    let is_windows_tauri_protocol = matches!(url.scheme(), "http" | "https")
        && url.host_str() == Some("tauri.localhost")
        && url.port().is_none();
    let is_fixed_dev_origin = cfg!(debug_assertions)
        && url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port() == Some(5173);

    is_tauri_protocol || is_windows_tauri_protocol || is_fixed_dev_origin
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let candidate_mode = match candidate_mode_requested() {
        Ok(candidate_mode) => candidate_mode,
        Err(error) => {
            eprintln!("{error}");
            std::process::exit(2);
        }
    };
    let mut context = tauri::generate_context!();
    let original_assets = context.set_assets(Box::new(EmptyAssets));
    let placeholder = context.set_assets(Box::new(AuditedAssetProvider::new(
        original_assets,
        audited_frontend_assets(),
    )));
    drop(placeholder);

    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            if candidate_mode {
                match emit_candidate_asset_record(app.handle()) {
                    Ok(()) => std::process::exit(0),
                    Err(error) => {
                        eprintln!("{error}");
                        std::process::exit(1);
                    }
                }
            }
            let window_config = app
                .config()
                .app
                .windows
                .iter()
                .find(|window| window.label == "main")
                .cloned()
                .ok_or("missing main window configuration")?;

            tauri::WebviewWindowBuilder::from_config(app, &window_config)?
                .on_navigation(is_allowed_app_navigation)
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                .build()?;
            Ok(())
        })
        .run(context)
        .expect("error while running Tauri application");
}

#[cfg(test)]
mod tests {
    use super::{
        build_embedded_asset_record, build_runtime_asset_manifest, candidate_mode_from_arguments,
        is_allowed_app_navigation, CandidateAssetResolver, ExpectedAsset,
    };
    use std::collections::BTreeMap;
    use std::ffi::OsString;
    use tauri::utils::assets::AssetKey;

    #[test]
    fn tauri_asset_keys_are_rooted_even_for_relative_requests() {
        assert_eq!(AssetKey::from("index.html").as_ref(), "/index.html");
    }

    #[test]
    fn candidate_audit_requires_the_exact_standalone_cli_trigger() {
        assert!(!candidate_mode_from_arguments(Vec::new()).unwrap());
        assert!(!candidate_mode_from_arguments([OsString::from("--normal-start")]).unwrap());
        assert!(candidate_mode_from_arguments([OsString::from(
            "--leke-audit-embedded-assets",
        )])
        .unwrap());
        assert!(candidate_mode_from_arguments([
            OsString::from("--leke-audit-embedded-assets"),
            OsString::from("unexpected"),
        ])
        .is_err());
    }

    #[test]
    fn allows_only_tauri_internal_origins_in_production_shape() {
        for allowed in [
            "tauri://localhost/index.html",
            "http://tauri.localhost/index.html",
            "https://tauri.localhost/assets/app.js",
        ] {
            assert!(is_allowed_app_navigation(&allowed.parse().unwrap()), "{allowed}");
        }

        for denied in [
            "https://example.com/",
            "file:///tmp/unreviewed.html",
            "tauri://evil.example/index.html",
            "http://tauri.localhost.evil.example/",
            "data:text/html,unreviewed",
        ] {
            assert!(!is_allowed_app_navigation(&denied.parse().unwrap()), "{denied}");
        }
    }

    #[test]
    fn allows_only_the_fixed_loopback_dev_origin_in_debug_builds() {
        assert!(is_allowed_app_navigation(
            &"http://127.0.0.1:5173/src/main.tsx".parse().unwrap()
        ));
        for denied in [
            "http://localhost:5173/",
            "http://127.0.0.1:5174/",
            "http://127.0.0.1:5173@example.com/",
            "ws://127.0.0.1:5173/",
        ] {
            assert!(!is_allowed_app_navigation(&denied.parse().unwrap()), "{denied}");
        }
    }

    struct FakeAssetResolver {
        advertised_paths: Vec<String>,
        bytes: BTreeMap<String, Vec<u8>>,
    }

    impl CandidateAssetResolver for FakeAssetResolver {
        fn paths(&self) -> Result<Vec<String>, String> {
            Ok(self.advertised_paths.clone())
        }

        fn get(&self, path: &str) -> Option<Vec<u8>> {
            self.bytes.get(path).cloned()
        }
    }

    fn expected_assets() -> Vec<ExpectedAsset> {
        vec![
            ExpectedAsset::for_test("/assets/app.js", b"application bytes"),
            ExpectedAsset::for_test("/index.html", b"<main></main>\n"),
        ]
    }

    fn matching_resolver() -> FakeAssetResolver {
        FakeAssetResolver {
            advertised_paths: vec!["/index.html".into(), "/assets/app.js".into()],
            bytes: BTreeMap::from([
                ("/assets/app.js".into(), b"application bytes".to_vec()),
                ("/index.html".into(), b"<main></main>\n".to_vec()),
            ]),
        }
    }

    #[test]
    fn candidate_manifest_reads_every_byte_from_the_runtime_resolver() {
        let manifest =
            build_runtime_asset_manifest(&matching_resolver(), &expected_assets()).unwrap();

        assert_eq!(manifest.files.len(), 2);
        assert_eq!(manifest.files[0].path, "assets/app.js");
        assert_eq!(manifest.total_bytes, 31);
    }

    #[test]
    fn candidate_audit_serializes_one_stdout_json_line_without_a_file_path() {
        let serialized = build_embedded_asset_record(
            &matching_resolver(),
            &expected_assets(),
            "1.0.1",
        )
        .unwrap();
        let value: serde_json::Value = serde_json::from_str(serialized.trim()).unwrap();

        assert!(serialized.ends_with('\n'));
        assert_eq!(serialized.lines().count(), 1);
        assert_eq!(value["schemaVersion"], 1);
        assert_eq!(value["mode"], "tauri-asset-resolver");
        assert_eq!(value["version"], "1.0.1");
        assert_eq!(value["embeddedAssets"]["files"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn candidate_manifest_rejects_changed_runtime_bytes() {
        let mut resolver = matching_resolver();
        resolver
            .bytes
            .insert("/assets/app.js".into(), b"changed runtime bytes".to_vec());

        let error = build_runtime_asset_manifest(&resolver, &expected_assets()).unwrap_err();
        assert!(error.contains("runtime asset bytes differ"), "{error}");
    }

    #[test]
    fn candidate_manifest_rejects_missing_or_extra_runtime_paths() {
        let mut missing = matching_resolver();
        missing.advertised_paths.pop();
        let missing_error = build_runtime_asset_manifest(&missing, &expected_assets()).unwrap_err();
        assert!(missing_error.contains("runtime asset path set differs"), "{missing_error}");

        let mut extra = matching_resolver();
        extra.advertised_paths.push("/unexpected.js".into());
        extra.bytes.insert("/unexpected.js".into(), b"unexpected".to_vec());
        let extra_error = build_runtime_asset_manifest(&extra, &expected_assets()).unwrap_err();
        assert!(extra_error.contains("runtime asset path set differs"), "{extra_error}");
    }
}
