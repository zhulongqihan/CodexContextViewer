#include <Windows.h>
#include <UIAutomation.h>
#include <wrl/client.h>
#include <cwchar>
#include <iostream>
#include <string>

using Microsoft::WRL::ComPtr;

struct Scope {
    HWND window;
    DWORD pid;
    HWND confirmedForeground;
    const wchar_t* expectedImage;
    FILETIME instance{};

    bool valid(bool initial = false) {
        DWORD owner = 0;
        GetWindowThreadProcessId(window, &owner);
        if (owner != pid || GetAncestor(window, GA_ROOT) != window || !IsWindowVisible(window)) return false;
        const HWND foreground = GetForegroundWindow();
        if (foreground != window) {
            RECT frame{};
            if (!foreground || foreground != confirmedForeground || !GetWindowRect(window, &frame)) return false;
            const POINT center{frame.left + (frame.right - frame.left) / 2,
                frame.top + (frame.bottom - frame.top) / 2};
            if (GetAncestor(WindowFromPoint(center), GA_ROOT) != window) return false;
        }
        wchar_t title[96]{};
        if (!GetWindowTextW(window, title, 96) || wcscmp(title, L"Context Viewer gate surface")) return false;
        const HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
        if (!process) return false;
        wchar_t image[1024]{};
        DWORD count = 1024;
        FILETIME created{}, ended{}, kernel{}, user{};
        const bool examined = QueryFullProcessImageNameW(process, 0, image, &count) &&
            GetProcessTimes(process, &created, &ended, &kernel, &user);
        CloseHandle(process);
        if (!examined || _wcsicmp(image, expectedImage)) return false;
        if (initial) instance = created;
        return CompareFileTime(&created, &instance) == 0;
    }
};

static ComPtr<IUIAutomationElement> find(IUIAutomation3* api, IUIAutomationElement* root,
    const wchar_t* name, CONTROLTYPEID type) {
    VARIANT value{};
    value.vt = VT_BSTR;
    value.bstrVal = SysAllocString(name);
    ComPtr<IUIAutomationCondition> named, typed, andCondition;
    HRESULT namedResult = api->CreatePropertyCondition(UIA_NamePropertyId, value, &named);
    VariantClear(&value);
    value.vt = VT_I4;
    value.lVal = type;
    if (FAILED(namedResult) || FAILED(api->CreatePropertyCondition(UIA_ControlTypePropertyId, value, &typed)) ||
        FAILED(api->CreateAndCondition(named.Get(), typed.Get(), &andCondition))) return {};
    ComPtr<IUIAutomationElementArray> found;
    int count = 0;
    if (FAILED(root->FindAll(TreeScope_Descendants, andCondition.Get(), &found)) || !found ||
        FAILED(found->get_Length(&count)) || count != 1) return {};
    ComPtr<IUIAutomationElement> result;
    if (FAILED(found->GetElement(0, &result))) return {};
    BOOL offscreen = TRUE;
    return SUCCEEDED(result->get_CurrentIsOffscreen(&offscreen)) && !offscreen ? result : nullptr;
}

static bool invoke(Scope& scope, IUIAutomationElement* button) {
    ComPtr<IUIAutomationInvokePattern> pattern;
    return button && scope.valid() && SUCCEEDED(button->GetCurrentPatternAs(UIA_InvokePatternId, IID_PPV_ARGS(&pattern)))
        && scope.valid() && SUCCEEDED(pattern->Invoke());
}

static unsigned long long utc_millis() {
    FILETIME now{};
    GetSystemTimePreciseAsFileTime(&now);
    ULARGE_INTEGER ticks{};
    ticks.LowPart = now.dwLowDateTime;
    ticks.HighPart = now.dwHighDateTime;
    return (ticks.QuadPart - 116444736000000000ULL) / 10000;
}

enum class Action { Cycle, Pin, Observe, Unpin };

static int test(Scope& scope, const std::wstring& link, Action action) {
    ComPtr<IUIAutomation3> api;
    if (!scope.valid(true) || FAILED(CoCreateInstance(__uuidof(CUIAutomation8), nullptr, CLSCTX_INPROC_SERVER,
        IID_PPV_ARGS(&api)))) return 3;
    if (FAILED(api->put_AutoSetFocus(FALSE)) || FAILED(api->put_ConnectionTimeout(150)) ||
        FAILED(api->put_TransactionTimeout(350))) return 3;
    ComPtr<IUIAutomationElement> panel;
    if (FAILED(api->ElementFromHandle(scope.window, &panel)) || !panel) return 4;
    const auto heading = find(api.Get(), panel.Get(), L"HostGate", UIA_TextControlTypeId);
    const auto field = find(api.Get(), panel.Get(), L"粘贴会话深链", UIA_EditControlTypeId);
    const auto pin = find(api.Get(), panel.Get(), L"固定会话", UIA_ButtonControlTypeId);
    const auto unpin = find(api.Get(), panel.Get(), L"恢复自动", UIA_ButtonControlTypeId);
    if (!heading || !field || !pin || !unpin) return 4;
    unsigned long long pinAt = 0;
    if (action == Action::Cycle || action == Action::Pin) {
        ComPtr<IUIAutomationValuePattern> value;
        if (!scope.valid() || FAILED(field->GetCurrentPatternAs(UIA_ValuePatternId, IID_PPV_ARGS(&value))) ||
            !scope.valid()) return 5;
        BSTR requested = SysAllocString(link.c_str());
        const bool set = requested && SUCCEEDED(value->SetValue(requested));
        SysFreeString(requested);
        if (!set) return 5;
        BSTR entered = nullptr;
        const bool enteredExactly = SUCCEEDED(value->get_CurrentValue(&entered)) && entered && link == entered;
        SysFreeString(entered);
        if (!enteredExactly) return 5;
        pinAt = utc_millis();
        if (!invoke(scope, pin.Get())) return 6;
    }
    bool pinnedB = false;
    for (int poll = 0; poll < 30 && scope.valid() && !pinnedB; ++poll) {
        pinnedB = find(api.Get(), panel.Get(), L"已固定会话", UIA_TextControlTypeId) &&
            find(api.Get(), panel.Get(), L"B", UIA_TextControlTypeId);
        if (!pinnedB) Sleep(100);
    }
    const auto pinnedAt = pinnedB ? utc_millis() : 0ULL;
    if (action == Action::Pin || action == Action::Observe) {
        std::cout << "{\"scope\":\"viewer-owned-panel\",\"pinAtUnixMs\":" << pinAt
            << ",\"pinnedBUiAtUnixMs\":" << pinnedAt << ",\"pinnedB\":" << (pinnedB ? "true" : "false") << "}\n";
        return pinnedB ? 0 : 7;
    }
    if (action == Action::Unpin && !pinnedB) return 7;
    const auto unpinAt = utc_millis();
    const bool unpinPressed = invoke(scope, unpin.Get());
    bool unpinned = false, automaticA = false;
    for (int poll = 0; poll < 35 && scope.valid() && unpinPressed && !automaticA; ++poll) {
        const bool confirmed = !!find(api.Get(), panel.Get(), L"会话已确认", UIA_TextControlTypeId);
        automaticA = confirmed && find(api.Get(), panel.Get(), L"A", UIA_TextControlTypeId);
        unpinned = automaticA || !!find(api.Get(), panel.Get(), L"会话未知", UIA_TextControlTypeId);
        if (!automaticA) Sleep(100);
    }
    std::cout << "{\"scope\":\"viewer-owned-panel\",\"pinAtUnixMs\":" << pinAt
        << ",\"pinnedBUiAtUnixMs\":" << pinnedAt << ",\"unpinAtUnixMs\":" << unpinAt
        << ",\"unpinnedUiAtUnixMs\":" << (unpinned ? utc_millis() : 0ULL)
        << ",\"pinnedB\":" << (pinnedB ? "true" : "false")
        << ",\"unpinned\":" << (unpinned ? "true" : "false")
        << ",\"automaticA\":" << (automaticA ? "true" : "false") << "}\n";
    return pinnedB && unpinned ? 0 : 7;
}

int wmain(int argc, wchar_t** argv) {
    if (argc != 6 || !argv[5][0]) return 2;
    wchar_t* end = nullptr;
    const auto handle = wcstoull(argv[1], &end, 16);
    if (!handle || !end || *end) return 2;
    const auto pid = wcstoul(argv[2], &end, 10);
    if (!pid || !end || *end) return 2;
    HWND confirmedForeground = nullptr;
    if (wcscmp(argv[3], L"none") != 0) {
        const auto host = wcstoull(argv[3], &end, 16);
        if (!host || !end || *end || host == handle) return 2;
        confirmedForeground = reinterpret_cast<HWND>(host);
    }
    auto action = Action::Cycle;
    if (wcscmp(argv[4], L"Pin") == 0) action = Action::Pin;
    else if (wcscmp(argv[4], L"Observe") == 0) action = Action::Observe;
    else if (wcscmp(argv[4], L"Unpin") == 0) action = Action::Unpin;
    else if (wcscmp(argv[4], L"Cycle") != 0) return 2;
    std::wstring link;
    if (!std::getline(std::wcin, link) || link.size() != 52 || link.compare(0, 16, L"codex://threads/")) return 2;
    GUID thread{};
    const auto guid = L"{" + link.substr(16) + L"}";
    const GUID empty{};
    if (FAILED(CLSIDFromString(guid.c_str(), &thread)) || IsEqualGUID(thread, empty)) return 2;
    const HRESULT initialized = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    if (FAILED(initialized)) return 3;
    SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    Scope scope{reinterpret_cast<HWND>(handle), pid, confirmedForeground, argv[5]};
    const int result = test(scope, link, action);
    CoUninitialize();
    return result;
}
