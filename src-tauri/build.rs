use sha2::{Digest, Sha256};
use std::{
    env, fs,
    path::{Path, PathBuf},
};

fn main() {
    generate_audited_frontend_assets();
    tauri_build::build();
}

fn generate_audited_frontend_assets() {
    let manifest_dir = PathBuf::from(
        env::var_os("CARGO_MANIFEST_DIR").expect("missing CARGO_MANIFEST_DIR"),
    );
    let dist_root = manifest_dir.join("../dist");
    let root_metadata = fs::symlink_metadata(&dist_root)
        .expect("frontend dist is missing; run npm run build first");
    assert!(
        root_metadata.is_dir() && !root_metadata.file_type().is_symlink(),
        "frontend dist must be a real directory"
    );
    let canonical_root = dist_root.canonicalize().expect("unable to canonicalize frontend dist");
    let mut files = Vec::new();
    visit_directory(&canonical_root, &canonical_root, &mut files);
    files.sort_by(|left, right| left.0.cmp(&right.0));
    assert!(!files.is_empty(), "frontend dist must contain at least one file");

    println!("cargo:rerun-if-changed={}", canonical_root.display());
    let mut generated = String::from(
        "pub(crate) fn audited_frontend_assets() -> Vec<ExpectedAsset> {\n    vec![\n",
    );
    for (relative_path, absolute_path, sha256) in files {
        println!("cargo:rerun-if-changed={}", absolute_path.display());
        let asset_key = format!("/{relative_path}");
        let source_literal = format!("{:?}", absolute_path.to_string_lossy());
        generated.push_str(&format!(
            concat!(
                "        ExpectedAsset {{ path: {:?}.into(), ",
                "bytes: include_bytes!({}).to_vec(), ",
                "sha256: {:?}.into() }},\n"
            ),
            asset_key, source_literal, sha256,
        ));
    }
    generated.push_str("    ]\n}\n");

    let out_dir = PathBuf::from(env::var_os("OUT_DIR").expect("missing OUT_DIR"));
    fs::write(out_dir.join("audited_frontend_assets.rs"), generated)
        .expect("unable to write audited frontend asset source");
}

fn visit_directory(root: &Path, directory: &Path, files: &mut Vec<(String, PathBuf, String)>) {
    let mut entries = fs::read_dir(directory)
        .expect("unable to read frontend dist directory")
        .map(|entry| entry.expect("unable to read frontend dist entry"))
        .collect::<Vec<_>>();
    entries.sort_by_key(|entry| entry.file_name());

    for entry in entries {
        let path = entry.path();
        let metadata = fs::symlink_metadata(&path).expect("unable to inspect frontend dist entry");
        assert!(!metadata.file_type().is_symlink(), "frontend dist must not contain links");
        if metadata.is_dir() {
            visit_directory(root, &path, files);
            continue;
        }
        assert!(metadata.is_file(), "frontend dist supports only files and directories");
        let canonical_path = path
            .canonicalize()
            .expect("unable to canonicalize frontend dist file");
        assert!(canonical_path.starts_with(root), "frontend dist file escaped the dist root");
        let relative = canonical_path
            .strip_prefix(root)
            .expect("frontend dist file escaped the dist root")
            .to_string_lossy()
            .replace('\\', "/");
        assert!(
            !relative.is_empty()
                && !relative.starts_with('/')
                && relative
                    .split('/')
                    .all(|part| !part.is_empty() && part != "." && part != ".."),
            "frontend dist contains a non-canonical path"
        );
        let bytes = fs::read(&canonical_path).expect("unable to read frontend dist file");
        files.push((relative, canonical_path, sha256_hex(&bytes)));
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}
