use std::env;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    println!("cargo:rerun-if-changed=assets/auroraops.rc");
    println!("cargo:rerun-if-changed=assets/auroraops.ico");

    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }

    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let out_dir = PathBuf::from(env::var("OUT_DIR").unwrap());
    let rc_path = manifest_dir.join("assets").join("auroraops.rc");
    let target_env = env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();

    if target_env == "gnu" {
        let res_obj = out_dir.join("auroraops_res.o");
        let windres_candidates = ["x86_64-w64-mingw32-windres", "windres"];
        let mut compiled = false;
        for tool in windres_candidates {
            if let Ok(status) = Command::new(tool)
                .arg("-I")
                .arg(manifest_dir.join("assets"))
                .arg(&rc_path)
                .arg("-O")
                .arg("coff")
                .arg("-o")
                .arg(&res_obj)
                .status()
            {
                if status.success() {
                    println!("cargo:rustc-link-arg={}", res_obj.display());
                    compiled = true;
                    break;
                }
            }
        }
        if !compiled {
            println!("cargo:warning=windres not found; Windows EXE icon resource skipped");
        }
    } else if target_env == "msvc" {
        let res_file = out_dir.join("auroraops.res");
        if let Ok(status) = Command::new("rc.exe")
            .arg("/fo")
            .arg(&res_file)
            .arg(&rc_path)
            .status()
        {
            if status.success() {
                println!("cargo:rustc-link-arg={}", res_file.display());
            }
        }
    }
}
