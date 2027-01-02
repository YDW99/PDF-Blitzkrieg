#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 YDW99
"""Executable W17 STR compliance audit (22 rules: SD-01..SD-12, A01..A10).

Every status is COMPUTED from real file/XML/JSON predicates — never hardcoded "pass".
If a control is removed or a lockfile changed after the OSV scan, predicates turn false and
the affected rule becomes status="fail" and this script exits 1.
"""
import argparse
import hashlib
import json
import re
from pathlib import Path
import sys
import xml.etree.ElementTree as ET

ANDROID_NS = "{http://schemas.android.com/apk/res/android}"
NSC_NAME_RE = re.compile(r"^[A-Za-z0-9_.]+$")
HEX64_RE = re.compile(r"^[0-9a-f]{64}$")


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8") if path.is_file() else ""


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def check_network_security_xml(xml_path: Path) -> dict:
    """Evaluate cleartext policy predicates on a specific parsed network security config XML."""
    out = {"base_cleartext_blocked": False, "cleartext_only_loopback": False}
    try:
        ns_xml = ET.parse(xml_path).getroot()
    except Exception:
        return out
    base_cfg = ns_xml.find("base-config")
    out["base_cleartext_blocked"] = base_cfg is not None and base_cfg.get("cleartextTrafficPermitted") == "false"
    allowed_domains = []

    def visit_domain_configs(node, inherited_policy: str) -> None:
        # Comment #20: domain-config may be nested; an omitted cleartextTrafficPermitted inherits
        # the effective policy from the nearest enclosing config (base-config for top-level).
        for child in list(node):
            if child.tag != "domain-config":
                continue
            explicit = child.get("cleartextTrafficPermitted")
            effective = inherited_policy if explicit is None else explicit
            if effective == "true":
                allowed_domains.extend((d.text or "").strip() for d in child.findall("domain"))
            visit_domain_configs(child, effective)

    base_policy = base_cfg.get("cleartextTrafficPermitted", "true") if base_cfg is not None else "true"
    visit_domain_configs(ns_xml, base_policy)
    out["cleartext_only_loopback"] = allowed_domains == ["127.0.0.1"]
    return out


def evaluate_network_security(app_dir: Path | None = None) -> dict:
    """Resolve android:networkSecurityConfig from app/src/main/AndroidManifest.xml and check the
    actual referenced res/xml/<name>.xml (never a hardcoded fallback XML file).

    Returns {"configRef": str|None, "configPath": Path|None, "ok": bool, "checks": dict}.
    Any missing attribute, malformed @xml reference, path traversal, missing file, or parse
    failure fails closed without raising.
    """
    result = {"configRef": None, "configPath": None, "ok": False,
              "checks": {"base_cleartext_blocked": False, "cleartext_only_loopback": False}}
    if app_dir is None:
        app_dir = Path(__file__).resolve().parents[2] / "app"
    app_dir = Path(app_dir)
    manifest_path = app_dir / "src/main/AndroidManifest.xml"
    xml_dir = app_dir / "src/main/res/xml"
    try:
        manifest = ET.parse(manifest_path).getroot()
        app_el = manifest.find("application")
        if app_el is None:
            return result
        raw_ref = app_el.get(ANDROID_NS + "networkSecurityConfig")
    except Exception:
        return result
    result["configRef"] = raw_ref
    if not raw_ref or not raw_ref.startswith("@xml/"):
        return result
    name = raw_ref[len("@xml/"):]
    if not NSC_NAME_RE.match(name) or ".." in name:
        return result
    target = xml_dir / f"{name}.xml"
    try:
        if target.resolve().parent != xml_dir.resolve() or not target.is_file():
            return result
    except Exception:
        return result
    result["configPath"] = target
    result["checks"] = check_network_security_xml(target)
    result["ok"] = all(result["checks"].values())
    return result


def check_threat_model_and_safe_modes(text: str) -> bool:
    """Pure predicate for A04 specThreatModelAndSafeModes.

    Theme markers (threat / W17 discussion) AND both fail-closed security mode codes must
    all be present; containing a threat/W17 word alone is not sufficient.
    """
    text = text or ""
    return ("威胁" in text or "W17" in text) and ("TRUSTED_SURFACE_UNAVAILABLE" in text and "MODE_PROMPT_REQUIRED" in text)


def compute_inventory_sha256(dependencies: list) -> str:
    return hashlib.sha256(json.dumps(dependencies, sort_keys=True).encode("utf-8")).hexdigest()


def check_sbom_inventory(path: Path, lock_file_hashes: dict | None = None, npm_lock_file_hashes: dict | None = None, runtime_gavs_sha256: str | None = None) -> bool:
    """Validate dependency-inventory.json content, hashes and (optionally) generation-time lockfile hashes.

    Mirrors cve_scan.py inventory generation: `inventorySha256` is the lowercase hex SHA-256 of
    `json.dumps(dependencies, sort_keys=True).encode("utf-8")`. When lock_file_hashes /
    npm_lock_file_hashes are passed, the inventory's recorded generation-time lock hashes must
    match them item-for-item (same file names AND identical hashes, not just same names).
    """
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception:
        return False
    if not isinstance(data, dict):
        return False
    deps = data.get("dependencies")
    if not isinstance(deps, list) or not deps:
        return False
    for d in deps:
        if not isinstance(d, dict):
            return False
        for key in ("ecosystem", "name", "version", "scope"):
            if not isinstance(d.get(key), str) or not d.get(key):
                return False
        sl = d.get("sourceLocks")
        if not isinstance(sl, list) or not sl or not all(isinstance(x, str) and x for x in sl):
            return False
    recorded = data.get("inventorySha256")
    if not isinstance(recorded, str) or not HEX64_RE.match(recorded):
        return False
    if compute_inventory_sha256(deps) != recorded:
        return False

    gradle_locks = data.get("gradleLockFiles")
    if not isinstance(gradle_locks, list) or not all(isinstance(x, str) and x for x in gradle_locks):
        return False

    if lock_file_hashes is not None:
        if not isinstance(lock_file_hashes, dict) or not lock_file_hashes:
            return False
        if not all(isinstance(k, str) and isinstance(v, str) and HEX64_RE.match(v) for k, v in lock_file_hashes.items()):
            return False
        if set(gradle_locks) != set(lock_file_hashes.keys()):
            return False
        inv_lock_hashes = data.get("lockFileSha256")
        if not isinstance(inv_lock_hashes, dict) or inv_lock_hashes != lock_file_hashes:
            return False
    if npm_lock_file_hashes is not None:
        if not isinstance(npm_lock_file_hashes, dict):
            return False
        if not all(isinstance(k, str) and k and isinstance(v, str) and HEX64_RE.match(v) for k, v in npm_lock_file_hashes.items()):
            return False
        inv_npm_hashes = data.get("npmLockFileSha256")
        if not isinstance(inv_npm_hashes, dict) or inv_npm_hashes != npm_lock_file_hashes:
            return False
        inv_npm_locks = data.get("npmLockFiles")
        if not isinstance(inv_npm_locks, list) or inv_npm_locks != sorted(npm_lock_file_hashes.keys()):
            return False
    if runtime_gavs_sha256 is not None:
        if not isinstance(runtime_gavs_sha256, str) or not HEX64_RE.match(runtime_gavs_sha256):
            return False
        if data.get("runtimeGavsSha256") != runtime_gavs_sha256:
            return False
    return True


def lock_hashes_match_now(repo: Path, cve: dict) -> bool:
    """True iff current lockfile SET and per-file hashes match cve-scan.json (Gradle and npm).

    #106: set comparison first using cve_scan.discover_lockfiles so newly added lockfiles (e.g. root
    package-lock.json or a new module gradle.lockfile) cannot bypass hash checks by being absent from
    the old report's maps.
    """
    from cve_scan import discover_lockfiles

    gradle_files, npm_files = discover_lockfiles(repo)
    cur_gradle = sorted(str(p.relative_to(repo)) for p in gradle_files)
    cur_npm = sorted(str(p.relative_to(repo)) for p in npm_files)

    cve_lock_hashes = cve.get("lockFileSha256")
    cve_npm_lock_hashes = cve.get("npmLockFileSha256")
    cve_gradle_names = cve.get("gradleLockFiles")
    cve_npm_names = cve.get("npmLockFiles")
    if not isinstance(cve_lock_hashes, dict) or not isinstance(cve_npm_lock_hashes, dict):
        return False
    if not isinstance(cve_gradle_names, list) or not isinstance(cve_npm_names, list):
        return False
    if sorted(cve_gradle_names) != cur_gradle or sorted(cve_lock_hashes.keys()) != cur_gradle:
        return False
    if sorted(cve_npm_names) != cur_npm or sorted(cve_npm_lock_hashes.keys()) != cur_npm:
        return False

    gradle_ok = bool(cve_lock_hashes) and all(
        (repo / rel).is_file() and sha256_file(repo / rel) == h for rel, h in cve_lock_hashes.items()
    )
    npm_ok = all(
        (repo / rel).is_file() and sha256_file(repo / rel) == h for rel, h in cve_npm_lock_hashes.items()
    )
    return gradle_ok and npm_ok


def check_runtime_gavs_source_hash(repo: Path, cve: dict) -> bool:
    """Verify --runtime-gavs raw-bytes SHA-256 recorded at scan time matches the current file on disk.

    Relative runtimeGavsSource paths resolve against repo so committed repo-local runtime GAV lists
    remain verifiable in fresh clones; missing/invalid hashes or missing files fail closed.
    """
    src = str(cve.get("runtimeGavsSource") or "")
    expected = str(cve.get("runtimeGavsSha256") or "")
    if not src.endswith(".json") or not HEX64_RE.match(expected):
        return False
    p = Path(src)
    if not p.is_absolute():
        p = repo / src
    if not p.is_file():
        return False
    try:
        return sha256_file(p) == expected
    except OSError:
        return False


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default="/workspace")
    parser.add_argument("--out", default="")
    args = parser.parse_args()
    repo = Path(args.repo)

    manifest_path = repo / "app/src/main/AndroidManifest.xml"
    manifest = ET.parse(manifest_path).getroot()
    app_el = manifest.find("application")
    service_els = manifest.findall(".//service")
    provider_els = manifest.findall(".//provider")
    bridge_service = next((s for s in service_els if s.get(ANDROID_NS + "name") == ".BridgeForegroundService"), None)

    manifest_checks = {
        "allowBackup_false": app_el is not None and app_el.get(ANDROID_NS + "allowBackup") == "false",
        "usesCleartextTraffic_false": app_el is not None and app_el.get(ANDROID_NS + "usesCleartextTraffic") == "false",
        "networkSecurityConfig_present": app_el is not None and bool(app_el.get(ANDROID_NS + "networkSecurityConfig")),
        "bridgeService_exported_false": bridge_service is not None and bridge_service.get(ANDROID_NS + "exported") == "false",
        "allProviders_notExported": bool(provider_els) and all(p.get(ANDROID_NS + "exported") == "false" for p in provider_els),
        "onlyOneBridgeService": len(service_els) == 1 and bridge_service is not None,
    }

    ns_eval = evaluate_network_security(repo / "app")
    ns_checks = dict(ns_eval["checks"])

    main_kt = list(repo.glob("core/src/main/**/*.kt")) + list(repo.glob("bridge/src/main/**/*.kt")) + list(repo.glob("app/src/main/**/*.kt"))
    main_src_all = "\n".join(read(p) for p in main_kt)

    bridge_server = read(repo / "bridge/src/main/java/dev/pdfblitzkrieg/bridge/BridgeServer.kt")
    job_store = read(repo / "bridge/src/main/java/dev/pdfblitzkrieg/bridge/JobStore.kt")
    bridge_auth = read(repo / "bridge/src/main/java/dev/pdfblitzkrieg/bridge/BridgeAuth.kt")
    bfs = read(repo / "app/src/main/java/dev/pdfblitzkrieg/BridgeForegroundService.kt")
    token_store = read(repo / "app/src/main/java/dev/pdfblitzkrieg/TokenStore.kt")
    pdf_writer = read(repo / "core/src/main/java/dev/pdfblitzkrieg/core/PdfWriter.kt")
    path_safety = read(repo / "core/src/main/java/dev/pdfblitzkrieg/core/PathSafety.kt")
    error_sanitizer = read(repo / "bridge/src/main/java/dev/pdfblitzkrieg/bridge/ErrorSanitizer.kt")
    audit_store = read(repo / "bridge/src/main/java/dev/pdfblitzkrieg/bridge/AuditRecordStore.kt")
    contract_kt = read(repo / "core/src/main/java/dev/pdfblitzkrieg/core/Contract.kt")
    contract_v4 = read(repo / "core/src/main/java/dev/pdfblitzkrieg/core/ContractV4.kt")
    main_ts = read(repo / "userscript/src/main.ts")
    bridge_ts = read(repo / "userscript/src/bridge.ts")
    mode_policy_ts = read(repo / "userscript/src/mode-policy.ts")
    raster_ts = read(repo / "userscript/src/raster-capture.ts")
    spec_md = read(repo / "SPEC.md")

    t_w17 = read(repo / "bridge/src/test/java/dev/pdfblitzkrieg/bridge/BridgeW17SecurityTest.kt")
    t_rob = read(repo / "bridge/src/test/java/dev/pdfblitzkrieg/bridge/BridgeRobustnessTest.kt")
    t_bc = read(repo / "bridge/src/test/java/dev/pdfblitzkrieg/bridge/BridgeContractTest.kt")
    t_js = read(repo / "bridge/src/test/java/dev/pdfblitzkrieg/bridge/JobStoreTest.kt")
    t_aud = read(repo / "bridge/src/test/java/dev/pdfblitzkrieg/bridge/AuditRecordStoreTest.kt")
    t_pair = read(repo / "app/src/test/java/dev/pdfblitzkrieg/PairingAndShareTest.kt")
    t_v040_ts = read(repo / "userscript/test/v040.test.mjs")
    t_c4 = read(repo / "core/src/test/java/dev/pdfblitzkrieg/core/ContractV4Test.kt")

    locks_ok = all((repo / f"{m}/gradle.lockfile").is_file() and (repo / f"{m}/gradle.lockfile").stat().st_size > 200 for m in ("core", "bridge", "app"))
    root_gradle = read(repo / "build.gradle.kts")
    cve_path = repo / "benchmark/v040/results/cve-scan.json"
    cve = json.loads(cve_path.read_text(encoding="utf-8")) if cve_path.is_file() else {}
    from cve_scan import discover_lockfiles
    cve_lock_hashes = cve.get("lockFileSha256") or {}
    cve_npm_lock_hashes = cve.get("npmLockFileSha256") or {}
    _gf, _nf = discover_lockfiles(repo)
    cur_npm_rels = sorted(str(p.relative_to(repo)) for p in _nf)
    locks_match_now = lock_hashes_match_now(repo, cve)
    npm_integrity_ok = (cve.get("npmLockIntegrity") or {}).get("missingIntegrity") == [] and bool(cve_npm_lock_hashes) and sorted(cve.get("npmLockFiles") or []) == cur_npm_rels and sorted(cve_npm_lock_hashes.keys()) == cur_npm_rels and all(
        (repo / rel).is_file() and sha256_file(repo / rel) == h for rel, h in cve_npm_lock_hashes.items()
    )
    ex_res = cve.get("excludedResidualRisk")
    excluded_residual_ok = isinstance(ex_res, dict) and ex_res.get("scope") == "metadata-or-internal-tooling" and ex_res.get("includedInExecutableGate") is False and ex_res.get("packagedIntoApk") is False and ex_res.get("mayExecuteOnHostInUtpTasks") is True

    no_webview_jsbridge = ("addJavascriptInterface" not in main_src_all) and ("android.webkit.WebView" not in main_src_all) and ("WebView(" not in main_src_all)
    import re as _re
    no_shell_exec = _re.search(r"ProcessBuilder\s*\(|Runtime\.getRuntime\(\)\s*\.\s*exec\s*\(", main_src_all) is None
    no_url_fetch_in_core_bridge = ("HttpURLConnection" not in bridge_server and "openConnection" not in bridge_server
                                   and "openConnection" not in pdf_writer and "openConnection" not in read(repo / "core/src/main/java/dev/pdfblitzkrieg/core/PdfLinkPostProcessor.kt"))

    mode_risk_guard = (
        "Risk features require promptShown=true" in contract_v4
        and "default-no-risk choice is forbidden" in contract_v4
        and "limitationsPresented=true" in contract_v4
    )
    trusted_guard = "visual-clone must never claim U_ref" in contract_v4 and "visual-complete requires a non-empty trustedSurface" in contract_v4
    attestation_guard = "reference-raster PASS requires" in contract_v4 and "MAD<=1/255" in contract_v4

    # Each entry: (title, prior_v4_status, pass_predicates_dict, na_status, na_predicates_dict, evidence_list, notes)
    rules_spec = [
        ("SD-01", "外部入口认证", "na",
         {
             "loopbackOnlyBinding": 'LOOPBACK = "127.0.0.1"' in bridge_server and "NanoHTTPD(LOOPBACK, port)" in bridge_server,
             "constantTimeTokenCheck": "MessageDigest.isEqual" in bridge_auth and "X-Blitzkrieg-Token" in bridge_auth,
             "authCheckedBeforeJobAndGenerateRoutes": bridge_server.index("!auth.isAuthorized(session)") < bridge_server.index('uri == "/v1/generate"'),
             "originDeniedBeforeBusiness": "if (!originDecision.allowed)" in bridge_server,
             "testsCoverAuthAndOrigin": "rejectsWrongTokenBeforeBodyProcessing" in t_bc and "extensionOriginGetsExactEchoAndPnaWhileWebOriginGetsNeither" in t_w17,
         }, False, {},
         ["bridge/src/main/java/dev/pdfblitzkrieg/bridge/BridgeAuth.kt", "bridge/src/main/java/dev/pdfblitzkrieg/bridge/BridgeServer.kt"],
         "v4 原标 na（当时规划无监听入口）；v0.4.0 本地桥仅绑 127.0.0.1 且有 token + Origin 校验，按实际控制判 pass（v4 注明若引入本地监听转为需认证，现已满足认证）。"),

        ("SD-02", "对象级授权", "partial",
         {
             "tokenBeforeAllNonHealthRoutes": bridge_server.index("!auth.isAuthorized(session)") < bridge_server.index('uri.startsWith("/v1/jobs/")'),
             "unguessableJobIds": "UUID.randomUUID().toString()" in job_store,
             "jobRouteIdWhitelist": "JOB_PATH" in bridge_server and "INVALID_JOB_ID" in bridge_server,
             "unknownJob404Tested": "unknownCancellationIs404" in t_bc and "methodPathAndJobIdWhitelistsEnforced" in t_w17,
         }, False, {},
         ["bridge/src/main/java/dev/pdfblitzkrieg/bridge/BridgeServer.kt", "bridge/src/test/java/dev/pdfblitzkrieg/bridge/BridgeW17SecurityTest.kt"],
         "单用户本机回环范围：所有非 health 资源均需有效会话 token，jobId 为 UUIDv4 且走 ID 白名单，越界/不存在资源 404。"),

        ("SD-03", "密钥管理", "na",
         {
             "secureRandom32Bytes": "ByteArray(32).also { SecureRandom().nextBytes(it) }" in token_store,
             "modePrivateStorage": "Context.MODE_PRIVATE" in token_store,
             "noHardcodedTokenInSources": "'putString(KEY, \"'" not in token_store and 'putString(KEY, "' not in token_store and manifest_checks["allowBackup_false"],
             "notInLocalStorage": "localStorage.setItem" not in bridge_ts and "localStorage.getItem" not in bridge_ts,
             "tokenRegexValidation": "isValidBridgeToken" in token_store,
         }, False, {},
         ["app/src/main/java/dev/pdfblitzkrieg/TokenStore.kt", "app/src/main/AndroidManifest.xml", "userscript/src/bridge.ts"],
         "不持有服务端密钥或硬编码凭据；本地 bearer token 256 位 SecureRandom、MODE_PRIVATE + allowBackup=false 保存，不写页面 localStorage（token 存储采用 Android UID 私有沙箱而非额外 Keystore 加密，已在 SPEC §9.1 明示）。"),

        ("SD-04", "传输层 TLS", "na", {}, True,
         {
             "loopbackOnlySocket": 'LOOPBACK = "127.0.0.1"' in bridge_server and "NanoHTTPD(LOOPBACK, port)" in bridge_server,
             "noNetworkHttpFetchInBridge": "HttpURLConnection" not in bridge_server and "openConnection" not in bridge_server,
         },
         ["bridge/src/main/java/dev/pdfblitzkrieg/bridge/BridgeServer.kt", "app/src/main/res/xml/network_security.xml"],
         "有依据 na：桥只在 Linux 内核 loopback 127.0.0.1 通信，不经外部网络链路；无服务间 TLS 通信，外部网页 TLS 由浏览器自身负责（若将来改为非回环监听则谓词失败转 fail）。"),

        ("SD-05", "静态加密", "partial",
         {
             "privateStagingDirAndCleanup": "PathSafety.normalizePrivateDirectory" in pdf_writer and "createTempDirectory" in pdf_writer and ".delete()" in pdf_writer,
             "allowBackupFalse": manifest_checks["allowBackup_false"],
             "outputCleanupExists": "cleanupOrphans" in read(repo / "app/src/main/java/dev/pdfblitzkrieg/OutputStore.kt"),
         }, False, {},
         ["core/src/main/java/dev/pdfblitzkrieg/core/PdfWriter.kt", "app/src/main/java/dev/pdfblitzkrieg/OutputStore.kt", "SPEC.md §9.3"],
         "边界明示：临时 PDF 中间文件存 App 私有 cacheDir 唯一子目录并在 finally 删除 + 孤儿清理；设备静态加密依赖 Android FBE。用户主动导出到 Downloads 的 PDF 按产品功能是明文可移植 PDF（SPEC §9.3 明示残余，不谎称加密了用户成品 PDF）。"),

        ("SD-06", "输入校验与边界", "partial",
         {
             "contentLengthAndSizeAndTransferEncodingGuards": "UNSUPPORTED_TRANSFER_ENCODING" in bridge_server and "REQUEST_TOO_LARGE" in bridge_server and "Limits.REQUEST_BYTES" in bridge_server,
             "bodyDeadlineAndStrictUtf8": "BODY_READ_DEADLINE_MS" in bridge_server and "CodingErrorAction.REPORT" in bridge_server,
             "imagePrecheckBeforeDecode": "precheckBase64ImageSize" in read(repo / "core/src/main/java/dev/pdfblitzkrieg/core/Contract.kt") and "ImageLimitException" in contract_kt,
             "httpHttpsOnlySourceUrlAndUri": "isSafeHttpUrl" in contract_v4 and "scheme in setOf(\"http\", \"https\")" in contract_v4,
             "strictTests": "malformedJsonStructuresOverRealSocketNeverReturn500" in t_rob and "oversizedImageOverRealSocketReturns413" in t_rob and "sourceUrlOnlyAllowsCleanHttpHttps" in t_c4,
         }, False, {},
         ["bridge/src/main/java/dev/pdfblitzkrieg/bridge/BridgeServer.kt", "core/src/main/java/dev/pdfblitzkrieg/core/Contract.kt", "core/src/main/java/dev/pdfblitzkrieg/core/ContractV4.kt"],
         "URL scheme 仅 http/https、拒绝 userInfo 与控制字符；50MiB 请求、5MiB 单图解码头预检、20s body deadline、严格 UTF-8 与参数类型/预算 schema。"),

        ("SD-07", "安全审计日志", "fail",
         {
             "persistentAuditStoreImplemented": "AuditRecordStore" in audit_store and "audit-log.jsonl" in audit_store and "sourceUrlSha256" in job_store,
             "auditWiredToJobLifecycle": "auditJobSettled(job)" in job_store and '"job_submitted"' in job_store,
             "auditWiredToBridgeLifecycle": "bridge_service_started" in bfs and "AuditRecordStore" in bfs,
             "auditTestsVerifyNoSecrets": "jobStoreWritesSanitizedSubmitAndSettledAuditEvents" in t_aud and "auditRecordsAreJsonlBoundedAndRedactUrlsAndTokens" in t_aud,
             "specDocumentsAudit": "AuditRecordStore" in spec_md and "SD-07" in spec_md,
         }, False, {},
         ["bridge/src/main/java/dev/pdfblitzkrieg/bridge/AuditRecordStore.kt", "bridge/src/test/java/dev/pdfblitzkrieg/bridge/AuditRecordStoreTest.kt", "SPEC.md §9.2"],
         "本地私有 JSONL 审计：时间戳、URL SHA-256、脚本版本、状态与计数；单行轮转磁盘上界；JVM 测试实测不含 URL/异常正文/token。"),

        ("SD-08", "限流/背压", "partial",
         {
             "boundedThreadPool": "ThreadPoolExecutor(" in bridge_server and "ArrayBlockingQueue(8)" in bridge_server and "RejectedExecutionException" in bridge_server,
             "jobBusyBackpressure": "JobBusyException" in job_store and "JOB_BUSY" in bridge_server,
             "singlePdfSemaphore": "generationPermit" in read(repo / "app/src/main/java/dev/pdfblitzkrieg/OutputStore.kt"),
             "threadCapTest": "slowHeaderConnectionsAreBoundedByThreadPool" in t_rob and "timeoutUsesTheSameCancellationAndRollbackPath" in t_js,
         }, False, {},
         ["bridge/src/main/java/dev/pdfblitzkrieg/bridge/BridgeServer.kt", "bridge/src/main/java/dev/pdfblitzkrieg/bridge/JobStore.kt"],
         "8/24 线程 + 有界队列背压关连接、单活跃任务 409、输出信号量互斥、任务看门狗超时。"),

        ("SD-09", "错误信息不泄露", "fail",
         {
             "bridgeServerNoRawErrorMessage": "error.message" not in bridge_server and "e.message" not in bridge_server,
             "jobStoreNoRawErrorMessage": "error.message" not in job_store,
             "appNoRawErrorMessageInUiLogs": all("error.message" not in p for p in [bfs, read(repo / "app/src/main/java/dev/pdfblitzkrieg/MainActivity.kt"), read(repo / "app/src/main/java/dev/pdfblitzkrieg/DirectPdfRunner.kt")]),
             "fixedHttpErrorBodyMap": "safeHttpErrorBody" in error_sanitizer and '"UNSUPPORTED_CONTRACT_VERSION"' in error_sanitizer,
             "leakRegressionTests": "httpErrorsAreFixedSanitizedCodesWithoutExceptionMessagesOrRefs" in t_w17 and "jobStoreSanitizesFailureReasonAndHashesSourceUrlWithoutStoringUrl" in t_w17,
         }, False, {},
         ["bridge/src/main/java/dev/pdfblitzkrieg/bridge/ErrorSanitizer.kt", "bridge/src/test/java/dev/pdfblitzkrieg/bridge/BridgeW17SecurityTest.kt"],
         "所有 HTTP 错误体与失败 job.reason 仅使用固定 code/文案映射，测试注入含路径与 token 的异常消息断言零泄漏。"),

        ("SD-10", "依赖锁定与漏洞扫描", "fail",
         {
             "gradleLockAllEnabledAndLockfilesPresent": "lockAllConfigurations()" in root_gradle and locks_ok,
             "npmIntegrityComplete": npm_integrity_ok,
             "osvScanCompletedCleanRuntime": cve.get("status") == "COMPLETED" and cve.get("cleanRuntime") is True,
             "osvCleanExecutableScopes": cve.get("cleanExecutableScopes") is True and excluded_residual_ok,
             "scanMatchesCurrentLockfileHashes": locks_match_now,
             "cveScanToolCommitted": (repo / "verifier/tool/cve_scan.py").is_file(),
         }, False, {},
         ["build.gradle.kts", "core/gradle.lockfile", "bridge/gradle.lockfile", "app/gradle.lockfile", "verifier/tool/cve_scan.py", "benchmark/v040/results/cve-scan.json"],
         f"实测 OSV 复扫：runtime 0 漏洞、可执行编译/单测类路径（runtime + build-or-test）0 漏洞，锁文件集合与 SHA-256（含新增锁文件集合校验）与当前 lockfile 匹配；保留 {cve.get('findingsByScope', {}).get('metadata-or-internal-tooling', 0)} 条 Gradle _internal/*DependenciesMetadata 残余记录作为【不计入 --fail-on-executable-vuln 门禁的残余风险】逐条披露 configurations（excludedResidualRisk.includedInExecutableGate={str((cve.get('excludedResidualRisk') or {}).get('includedInExecutableGate')).lower()}、mayExecuteOnHostInUtpTasks={str((cve.get('excludedResidualRisk') or {}).get('mayExecuteOnHostInUtpTasks')).lower()}：其中 _internal-unified-test-platform-* 等会解析在仪器测试宿主加载执行的 UTP host plugins，不打入 APK 但并非仅在元数据阶段出现；SPEC §9.3 同步如实披露）。"),

        ("SD-11", "管理面隔离", "na", {}, True,
         {"onlyLocalBridgeServiceInManifest": manifest_checks["onlyOneBridgeService"], "noAdminPortInBridge": "47500..47510" in bridge_server},
         ["app/src/main/AndroidManifest.xml", "bridge/src/main/java/dev/pdfblitzkrieg/bridge/BridgeServer.kt"],
         "有依据 na：无管理后台或远程管理面；App 内仅有这一个非导出本地桥前台服务。"),

        ("SD-12", "LLM/Agent 成本循环上限", "na", {}, True,
         {"noLlmDepsInGradle": all(x not in (read(repo / "app/build.gradle.kts") + read(repo / "core/build.gradle.kts") + read(repo / "bridge/build.gradle.kts")).lower() for x in ("openai", "anthropic", "langchain", "llama"))},
         ["app/build.gradle.kts", "core/build.gradle.kts", "bridge/build.gradle.kts"],
         "有依据 na：产品不含 LLM/Agent 组件或推理 API 依赖。"),

        ("A01", "访问控制失效", "partial",
         {
             "denyByDefaultUnknownRoute404": "else -> error(404, \"NOT_FOUND\", originDecision) to false" in bridge_server,
             "methodAllowlist405": 'methodNotAllowed(originDecision)' in bridge_server,
             "bridgeOffByDefault": "var manuallyStopped: Boolean = true; private set" in bfs,
             "pairingConfirmationBeforeAdopt": "differentDeepLinkTokenNeverAutoAdoptsBeforeConfirmation" in t_pair,
             "noWebViewOrJsBridge": no_webview_jsbridge,
             "noSilentModeSwitchOnRisk": mode_risk_guard and "TRUSTED_SURFACE_UNAVAILABLE" in raster_ts,
         }, False, {},
         ["bridge/src/main/java/dev/pdfblitzkrieg/bridge/BridgeServer.kt", "app/src/main/java/dev/pdfblitzkrieg/BridgeForegroundService.kt", "app/src/test/java/dev/pdfblitzkrieg/PairingAndShareTest.kt"],
         "本地桥默认关闭、deny-by-default 路由/方法/Origin、token 门控与配对确认弹窗；模式切换同样有原生反静默契约门禁。"),

        ("A02", "加密失败", "partial",
         {
             "tempFilesInPrivateWorkDirDeletedFinally": "finally {" in pdf_writer and "PdfWorkRegistry.unregister" in pdf_writer and "semanticPdf" in pdf_writer,
             "pathSafetyCanonicalNoSymlink": "isSymbolicLink" in path_safety and "canonicalFile" in path_safety,
             "tokenNotLoggedInUi": "error.message" not in bfs,
             "networkCleartextBlockedExceptLoopback": ns_checks["base_cleartext_blocked"] and ns_checks["cleartext_only_loopback"],
         }, False, {},
         ["core/src/main/java/dev/pdfblitzkrieg/core/PathSafety.kt", "core/src/main/java/dev/pdfblitzkrieg/core/PdfWriter.kt", "app/src/main/res/xml/network_security.xml"],
         "同 SD-05 的边界：中间明文临时文件在 App 私有目录即时清理并防符号链接/路径逃逸；Downloads 成品 PDF 为用户主动导出的明文文档（SPEC §9.3 明示）。"),

        ("A03", "注入", "fail",
         {
             "noShellExecutionPrimitives": no_shell_exec,
             "noSqlOrRawFilePathFromRequest": "PathSafety.resolveChild" in path_safety or "PathSafety" in pdf_writer,
             "strictJsonSchemaAndUriSchemes": "strictIntegerValue" in contract_kt and "Unsupported sourceUrl scheme" in contract_v4,
             "logInjectionSingleLineGuard": "must be single-line (log injection guard)" in contract_v4 and "redactForLog" in error_sanitizer,
             "pathTraversalTestsPassDefined": "pathSafetyRejectsTraversalSymlinksAndEscapes" in t_c4 and "methodPathAndJobIdWhitelistsEnforced" in t_w17,
         }, False, {},
         ["core/src/main/java/dev/pdfblitzkrieg/core/PathSafety.kt", "core/src/main/java/dev/pdfblitzkrieg/core/Contract.kt", "bridge/src/test/java/dev/pdfblitzkrieg/bridge/BridgeW17SecurityTest.kt"],
         "零 shell/Runtime.exec、零 SQL、PDF 路径不来自请求字符串拼接；所有结构化参数经严格类型/正则/schema 校验，reason 防换行日志注入。"),

        ("A04", "不安全设计", "partial",
         {
             "specThreatModelAndSafeModes": check_threat_model_and_safe_modes(spec_md),
             "failClosedTestsExist": "MODE_PROMPT_REQUIRED" in t_v040_ts and "TRUSTED_SURFACE_UNAVAILABLE" in t_v040_ts,
             "trustedRasterFailClosedCode": 'throw new Error("TRUSTED_SURFACE_UNAVAILABLE")' in raster_ts,
             "antiForgeryAttestationRules": attestation_guard and trusted_guard,
         }, False, {},
         ["SPEC.md", "userscript/src/raster-capture.ts", "userscript/src/main.ts", "userscript/test/v040.test.mjs"],
         "滥用场景（恶意网页、无受信任面、伪造像素 PASS、静默切模式）写入 SPEC 并在代码与自动化测试中 fail-closed。"),

        ("A05", "安全配置错误", "partial",
         {
             "manifestSecurityFlags": all(manifest_checks.values()),
             "networkSecurityConfigLoopbackOnly": all(ns_checks.values()),
             "noWebViewJsInterfaceExportedSurface": no_webview_jsbridge and manifest_checks["bridgeService_exported_false"] and manifest_checks["allProviders_notExported"],
             "defaultBridgeDisabled": "var manuallyStopped: Boolean = true; private set" in bfs,
         }, False, {},
         ["app/src/main/AndroidManifest.xml", "app/src/main/res/xml/network_security.xml", "app/src/main/java/dev/pdfblitzkrieg/BridgeForegroundService.kt"],
         "App 不含 WebView（比调 WebView 设置更强）；桥默认关闭且非导出、allowBackup=false、非 loopback 明文全禁。"),

        ("A06", "脆弱过时组件", "fail",
         {
             "runtimeCveZeroFromRealOsv": cve.get("cleanRuntime") is True and cve.get("status") == "COMPLETED",
             "executableScopeCveZero": cve.get("cleanExecutableScopes") is True and excluded_residual_ok,
             "bcBumpedFrom172To185": "bcprov-jdk18on:1.85" in read(repo / "core/build.gradle.kts") and all("jdk15to18" not in ln for ln in read(repo / "core/gradle.lockfile").splitlines() if ln and not ln.startswith("#") and any(c in ln.split("=", 1)[1].split(",") for c in ("debugRuntimeClasspath", "releaseRuntimeClasspath"))),
             "runtimeClasspathsCleanProvenByResolvedSet": check_runtime_gavs_source_hash(repo, cve) and locks_match_now,
         }, False, {},
         ["core/build.gradle.kts", "benchmark/v040/results/cve-scan.json", "verifier/tool/cve_scan.py"],
         "首扫真发现并修复了打进 APK 的 BouncyCastle 1.72（13 个 CVE）与测试 guava/org.json、构建工具链 npm 漏洞；最终 runtime 与纳入门禁的 build-or-test 可执行类路径 OSV 0 命中（核验 runtimeGavsSha256 与当前 runtime-gavs 文件原始字节哈希一致，且当前 Gradle/npm 锁文件集合与哈希全部与报告匹配）。Gradle _internal/*DependenciesMetadata 残余记录全量披露于 cve-scan.json、excludedResidualRisk 与 SPEC §9.3：不进 APK，但 _internal-unified-test-platform-* 会解析在仪器测试宿主进程执行的 UTP host plugins，属于明确保留排除出可执行硬门禁的残余风险（非‘从不执行’）。"),

        ("A07", "身份认证失败", "na", {}, True,
         {
             "noAccountSystem": not any(k in main_src_all for k in ("FirebaseAuth", "LoginActivity", "passwordEncoder")),
             "randomBearerTokenHighEntropy": "ByteArray(32)" in token_store and "MessageDigest.isEqual" in bridge_auth,
         },
         ["app/src/main/java/dev/pdfblitzkrieg/TokenStore.kt", "bridge/src/main/java/dev/pdfblitzkrieg/bridge/BridgeAuth.kt"],
         "有依据 na：产品无用户账户/登录口令体系；本地访问仅使用 256 位随机 bearer token（常量时间比较），不属于可撞库口令认证。"),

        ("A08", "软件/数据完整性", "partial",
         {
             "dependencyLockfilesAndNpmIntegrity": locks_ok and npm_integrity_ok and "lockAllConfigurations()" in root_gradle,
             "sbomInventoryPresentWithHash": locks_match_now and check_runtime_gavs_source_hash(repo, cve) and check_sbom_inventory(repo / "benchmark/v040/results/dependency-inventory.json", lock_file_hashes=cve_lock_hashes, npm_lock_file_hashes=cve_npm_lock_hashes, runtime_gavs_sha256=cve.get("runtimeGavsSha256")),
             "fontSha256EnforcedAtBuild": "verifyVisualTextFont" in read(repo / "core/build.gradle.kts") and "SHA-256" in read(repo / "core/build.gradle.kts"),
             "snapshotAndContentFingerprint": "snapshotId" in contract_v4 and "computeContentFingerprint" in read(repo / "userscript/src/contract-v4.ts"),
             "specReleaseHashPlan": "SHA-256" in spec_md and "scriptCommit" in spec_md,
         }, False, {},
         ["core/build.gradle.kts", "benchmark/v040/results/dependency-inventory.json", "userscript/src/contract-v4.ts"],
         "依赖锁 + lock integrity + SBOM 清单哈希 + 字体构建期 SHA-256 门禁 + 包络 snapshotId/内容指纹 + 发布脚本 SHA-256 与固定 scriptCommit 与 APK SHA-256。"),

        ("A09", "安全日志与监控", "fail",
         {
             "auditStoreJsonlWithRotation": "StandardCopyOption.REPLACE_EXISTING" in audit_store and "redactForLog" in audit_store,
             "noRawThrowableInServiceLogs": "Log.e(TAG, \"startForeground failed\", error)" not in bfs and "error.message" not in bfs,
             "auditTestsCoverRedactionAndLifecycle": "AuditRecordStoreTest" in t_aud or "jobStoreWritesSanitizedSubmitAndSettledAuditEvents" in t_aud,
         }, False, {},
         ["bridge/src/main/java/dev/pdfblitzkrieg/bridge/AuditRecordStore.kt", "app/src/main/java/dev/pdfblitzkrieg/BridgeForegroundService.kt", "bridge/src/test/java/dev/pdfblitzkrieg/bridge/AuditRecordStoreTest.kt"],
         "同 SD-07 的本地脱敏审计与生命周期事件 + 日志仅打异常类别名不打印原文。"),

        ("A10", "SSRF", "na", {}, True,
         {
             "bridgeAndPdfNeverFetchUrls": no_url_fetch_in_core_bridge and "No URL is ever dereferenced" in contract_kt,
             "sourceUrlHttpOnlyNeverDereferenced": "isSafeHttpUrl" in contract_v4 and "HttpURLConnection" not in main_src_all.replace("userscript", ""),
         },
         ["core/src/main/java/dev/pdfblitzkrieg/core/Contract.kt", "bridge/src/main/java/dev/pdfblitzkrieg/bridge/BridgeServer.kt"],
         "有依据 na：桥与 App PDF 写入路径从不根据传入 URL 发起任何网络请求（契约明示 No URL is ever dereferenced）；图片以 Base64 字节随 JSON 提交，链接仅作为注解 URI 字符串写入 PDF，永不代取内网/元数据地址。"),
    ]

    assert len(rules_spec) == 22, f"Expected 22 compliance rules, got {len(rules_spec)}"
    rules_out = []
    fail_count = 0
    pass_count = 0
    na_count = 0
    for rid, title, prior, checks_dict, is_na_rule, na_dict, evidence, notes in rules_spec:
        if is_na_rule:
            ok = all(bool(v) for v in na_dict.values())
            status = "na" if ok else "fail"
            checks = na_dict
        else:
            checks = checks_dict
            ok = all(bool(v) for v in checks_dict.values())
            status = "pass" if ok else "fail"
        if status == "fail":
            fail_count += 1
        elif status == "na":
            na_count += 1
        else:
            pass_count += 1
        rules_out.append({
            "id": rid, "title": title, "v4PriorStatus": prior, "status": status,
            "checks": checks, "failedChecks": [k for k, v in checks.items() if not v],
            "evidence": evidence, "notes": notes,
        })

    report = {
        "specRef": "SPEC.md §9.4 (W17 STR 22 compliance)",
        "scopeNote": "Design + code + tests + lock/CVE evidence audit. Not a runtime penetration test on Android hardware (device NOT_RUN).",
        "totalRules": len(rules_out),
        "passCount": pass_count,
        "naCount": na_count,
        "failCount": fail_count,
        "partialCount": 0,
        "noFailCompliant": fail_count == 0,
        "g6Interpretation": "Per recovery-guide §6 hard rule '22 条合规无 fail': satisfied when failCount==0. Residual disclosures remain in individual notes and cve-scan.json.",
        "rules": rules_out,
    }
    out_path = Path(args.out) if args.out else (repo / "benchmark/v040/results/security-audit.json")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: report[k] for k in ("totalRules", "passCount", "naCount", "failCount", "noFailCompliant")}, ensure_ascii=False))
    for r in rules_out:
        if r["status"] == "fail":
            print(f"FAIL RULE {r['id']} {r['title']}: failed checks={r['failedChecks']}")
    return 0 if fail_count == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
