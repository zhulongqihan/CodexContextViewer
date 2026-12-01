#include <Windows.h>
#include <appmodel.h>
#include <UIAutomation.h>
#include <wrl/client.h>
#include <array>
#include <cstdint>
#include <cwchar>
#include <iostream>
#include <string>
#include <string_view>

using Microsoft::WRL::ComPtr;

namespace {

constexpr wchar_t Package[] = L"OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0";
constexpr wchar_t Title[] = L"CCV Spike";

bool starts(std::wstring_view value, std::wstring_view prefix) {
    return value.size() >= prefix.size() && value.substr(0, prefix.size()) == prefix;
}

bool id_is_canonical(std::wstring_view value) {
    if (value.size() != 36 || value == L"00000000-0000-0000-0000-000000000000") return false;
    for (size_t index = 0; index < value.size(); ++index) {
        const wchar_t c = value[index];
        const bool separator = index == 8 || index == 13 || index == 18 || index == 23;
        if (separator ? c != L'-' : !((c >= L'0' && c <= L'9') || (c >= L'a' && c <= L'f'))) return false;
    }
    return true;
}

bool is_loopback_origin(std::wstring_view before_path) {
    if (!starts(before_path, L"http://") && !starts(before_path, L"https://")) return false;
    auto authority = before_path.substr(before_path.find(L"://") + 3);
    const size_t colon = authority.find(L':');
    const auto host = authority.substr(0, colon);
    if (host != L"localhost" && host != L"127.0.0.1") return false;
    if (colon == std::wstring_view::npos) return true;
    const auto port = authority.substr(colon + 1);
    return !port.empty() && port.size() <= 5 && port.find_first_not_of(L"0123456789") == std::wstring_view::npos;
}

int route_alias(std::wstring_view value, const std::array<std::wstring, 2>& ids) {
    constexpr std::wstring_view official = L"codex://threads/";
    constexpr std::wstring_view local = L"/local/";
    if (starts(value, official)) value.remove_prefix(official.size());
    else {
        const size_t path = value.find(local);
        if (path == std::wstring_view::npos || path + local.size() + 36 != value.size()) return -1;
        const auto before = value.substr(0, path);
        if (!(before.empty() || before == L"app://-" || before == L"app://-/index.html#" || is_loopback_origin(before))) return -1;
        value.remove_prefix(path + local.size());
    }
    if (value == ids[0]) return 0;
    if (value == ids[1]) return 1;
    return -1;
}

bool frame_inside(RECT item, RECT host) {
    const LONG width = host.right - host.left;
    const LONG height = host.bottom - host.top;
    return width > 0 && height > 0 && item.right - item.left >= 45 && item.bottom - item.top >= 10 &&
        item.left >= host.left && item.right <= host.left + width * 46 / 100 &&
        item.top >= host.top + height / 24 && item.bottom <= host.bottom && item.bottom - item.top <= 90;
}

bool exact_link_payload(const wchar_t* data, std::size_t bytes, std::wstring_view expected) {
    constexpr std::size_t largest_clipboard_buffer = 256;
    return data && expected.size() == 52 && bytes >= (expected.size() + 1) * sizeof(wchar_t) &&
        bytes <= largest_clipboard_buffer && data[expected.size()] == L'\0' &&
        std::wstring_view(data, expected.size()) == expected;
}

bool contains(RECT outer, RECT inner) {
    return inner.left >= outer.left && inner.top >= outer.top && inner.right <= outer.right &&
        inner.bottom <= outer.bottom && inner.right > inner.left && inner.bottom > inner.top;
}

bool composer_container(RECT group, RECT frame, RECT edit, RECT button) {
    return contains(frame, group) && contains(group, edit) && contains(group, button) &&
        group.top >= frame.top + (frame.bottom - frame.top) / 2 &&
        group.bottom - group.top <= (frame.bottom - frame.top) / 3;
}

bool marks_current_page(std::wstring_view properties) {
    if (properties.size() > 1024) return false;
    std::size_t start = 0;
    bool escaped = false;
    for (std::size_t index = 0; index < properties.size(); ++index) {
        const auto character = properties[index];
        if (escaped) { escaped = false; continue; }
        if (character == L'\\') { escaped = true; continue; }
        if (character != L';') continue;
        if (properties.substr(start, index - start) == L"current=page") return true;
        start = index + 1;
    }
    return properties.substr(start) == L"current=page";
}

bool same_element(IUIAutomation3* api, IUIAutomationElement* first, IUIAutomationElement* second) {
    BOOL equal = FALSE;
    return first && second && SUCCEEDED(api->CompareElements(first, second, &equal)) && equal;
}

struct Scope {
    HWND window;
    DWORD pid = 0;
    DWORD tid = 0;
    FILETIME instance{};

    bool valid(bool initial = false, bool foreground = true) {
        if (!window || GetAncestor(window, GA_ROOT) != window || !IsWindowVisible(window) || IsIconic(window) ||
            (foreground && GetForegroundWindow() != window)) return false;
        DWORD owner = 0;
        const DWORD owner_thread = GetWindowThreadProcessId(window, &owner);
        if (!owner_thread) return false;
        const HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, owner);
        if (!process) return false;
        wchar_t package[256]{}, image[1024]{};
        UINT32 package_size = static_cast<UINT32>(std::size(package));
        DWORD image_size = static_cast<DWORD>(std::size(image));
        FILETIME created{}, exited{}, kernel{}, user{};
        const bool checked = GetPackageFullName(process, &package_size, package) == ERROR_SUCCESS && !wcscmp(package, Package) &&
            QueryFullProcessImageNameW(process, 0, image, &image_size) && GetProcessTimes(process, &created, &exited, &kernel, &user);
        CloseHandle(process);
        const wchar_t* basename = wcsrchr(image, L'\\');
        if (!checked || !basename || _wcsicmp(basename + 1, L"ChatGPT.exe")) return false;
        if (initial) { pid = owner; tid = owner_thread; instance = created; }
        return pid == owner && tid == owner_thread && CompareFileTime(&instance, &created) == 0;
    }
};

int resolve_route(IUIAutomationElement* element, const std::array<std::wstring, 2>& ids) {
    BSTR text = nullptr;
    ComPtr<IUIAutomationLegacyIAccessiblePattern> legacy;
    if (SUCCEEDED(element->GetCurrentPatternAs(UIA_LegacyIAccessiblePatternId, IID_PPV_ARGS(&legacy))) && legacy)
        legacy->get_CurrentValue(&text);
    const int legacy_alias = text ? route_alias({text, SysStringLen(text)}, ids) : -1;
    SysFreeString(text);
    VARIANT value{};
    const int value_alias = SUCCEEDED(element->GetCurrentPropertyValueEx(UIA_ValueValuePropertyId, TRUE, &value)) &&
        value.vt == VT_BSTR && value.bstrVal ? route_alias({value.bstrVal, SysStringLen(value.bstrVal)}, ids) : -1;
    VariantClear(&value);
    if (legacy_alias >= 0 && value_alias >= 0 && legacy_alias != value_alias) return -1;
    return legacy_alias >= 0 ? legacy_alias : value_alias;
}

struct Row {
    ComPtr<IUIAutomationElement> list_item;
    ComPtr<IUIAutomationElement> action_element;
    ComPtr<IUIAutomationInvokePattern> action;
};

struct Rows {
    std::array<Row, 2> matched;
    unsigned eligible = 0;
    unsigned route_proofs = 0;
    bool ambiguous = false;
};

bool is_current_page(IUIAutomationElement* element) {
    BSTR properties = nullptr;
    const bool current = element && SUCCEEDED(element->get_CurrentAriaProperties(&properties)) && properties &&
        marks_current_page({properties, SysStringLen(properties)});
    SysFreeString(properties);
    return current;
}

int current_alias(const Rows& rows) {
    if (rows.ambiguous || rows.eligible != 2 || rows.route_proofs != 2) return -1;
    const auto current = [&rows](std::size_t index) {
        const auto& row = rows.matched[index];
        return is_current_page(row.action_element.Get()) || is_current_page(row.list_item.Get());
    };
    const bool a = current(0), b = current(1);
    return a == b ? -1 : a ? 0 : 1;
}

Rows exact_rows(IUIAutomation3* api, Scope& scope, const std::array<std::wstring, 2>& ids) {
    Rows rows;
    RECT frame{};
    ComPtr<IUIAutomationElement> root;
    ComPtr<IUIAutomationTreeWalker> walk;
    if (!GetWindowRect(scope.window, &frame) || FAILED(api->ElementFromHandle(scope.window, &root)) || !root ||
        FAILED(api->get_RawViewWalker(&walk)) || !walk) return rows;

    VARIANT name{};
    name.vt = VT_BSTR;
    name.bstrVal = SysAllocString(Title);
    ComPtr<IUIAutomationCondition> named;
    const HRESULT named_result = name.bstrVal ? api->CreatePropertyCondition(UIA_NamePropertyId, name, &named) : E_OUTOFMEMORY;
    VariantClear(&name);
    ComPtr<IUIAutomationElementArray> found;
    int count = 0;
    if (FAILED(named_result) || FAILED(root->FindAll(TreeScope_Descendants, named.Get(), &found)) || !found ||
        FAILED(found->get_Length(&count)) || count < 0 || count > 28) return rows;
    std::array<ComPtr<IUIAutomationElement>, 2> eligible;
    for (int index = 0; index < count; ++index) {
        ComPtr<IUIAutomationElement> item;
        if (FAILED(found->GetElement(index, &item)) || !item) continue;
        RECT box{};
        BOOL offscreen = TRUE, enabled = FALSE;
        int pid = 0;
        CONTROLTYPEID type = 0;
        if (FAILED(item->get_CurrentProcessId(&pid)) || static_cast<DWORD>(pid) != scope.pid ||
            FAILED(item->get_CurrentBoundingRectangle(&box)) || !frame_inside(box, frame) ||
            FAILED(item->get_CurrentIsOffscreen(&offscreen)) || offscreen || FAILED(item->get_CurrentIsEnabled(&enabled)) || !enabled ||
            FAILED(item->get_CurrentControlType(&type)) || (type != UIA_HyperlinkControlTypeId &&
                type != UIA_ButtonControlTypeId && type != UIA_GroupControlTypeId && type != UIA_ListItemControlTypeId)) continue;
        auto parent = item;
        bool found_list_item = false;
        for (int depth = 0; depth < 4 && parent; ++depth) {
            CONTROLTYPEID parent_type = 0;
            if (SUCCEEDED(parent->get_CurrentControlType(&parent_type)) && parent_type == UIA_ListItemControlTypeId) {
                RECT parent_box{};
                BSTR parent_title = nullptr;
                const bool named_parent = SUCCEEDED(parent->get_CurrentName(&parent_title)) && parent_title && !wcscmp(parent_title, Title);
                SysFreeString(parent_title);
                found_list_item = named_parent && SUCCEEDED(parent->get_CurrentBoundingRectangle(&parent_box)) && frame_inside(parent_box, frame);
                break;
            }
            ComPtr<IUIAutomationElement> up;
            if (FAILED(walk->GetParentElement(parent.Get(), &up))) break;
            parent = std::move(up);
        }
        if (!found_list_item) continue;
        if (!same_element(api, parent.Get(), eligible[0].Get()) && !same_element(api, parent.Get(), eligible[1].Get())) {
            if (rows.eligible == eligible.size()) { rows.ambiguous = true; return rows; }
            eligible[rows.eligible++] = parent;
        }
        const int alias = resolve_route(item.Get(), ids);
        if (alias < 0) continue;
        if (rows.matched[1 - alias].list_item && same_element(api, rows.matched[1 - alias].list_item.Get(), parent.Get())) {
            rows.ambiguous = true;
            return rows;
        }
        auto& row = rows.matched[alias];
        if (row.list_item && !same_element(api, row.list_item.Get(), parent.Get())) { rows.ambiguous = true; return rows; }
        ComPtr<IUIAutomationInvokePattern> action;
        if (FAILED(item->GetCurrentPatternAs(UIA_InvokePatternId, IID_PPV_ARGS(&action))) || !action) continue;
        if (!row.list_item) ++rows.route_proofs;
        row.list_item = parent;
        row.action_element = item;
        row.action = std::move(action);
    }
    return rows;
}

bool self_test() {
    const std::array<std::wstring, 2> ids{L"11111111-1111-4111-8111-111111111111", L"22222222-2222-4222-8222-222222222222"};
    const auto link = L"codex://threads/" + ids[0];
    const auto different_link = L"codex://threads/" + ids[1];
    const auto suffixed_link = link + L"?another=value";
    constexpr RECT frame{0, 0, 800, 600};
    constexpr RECT input{260, 480, 580, 550};
    constexpr RECT send{590, 500, 625, 541};
    const std::array results{
        id_is_canonical(ids[0]), !id_is_canonical(L"11111111-1111-4111-8111-11111111111X"),
        !id_is_canonical(L"00000000-0000-0000-0000-000000000000"),
        route_alias(L"codex://threads/" + ids[0], ids) == 0,
        route_alias(L"app://-/local/" + ids[1], ids) == 1,
        route_alias(L"http://localhost:7777/local/" + ids[1], ids) == 1,
        route_alias(L"http://localhost.evil.invalid/local/" + ids[0], ids) == -1,
        route_alias(L"codex://threads/" + ids[0] + L"/extra", ids) == -1,
        route_alias(L"/local/33333333-3333-4333-8333-333333333333", ids) == -1,
        route_alias(L"/local/" + ids[0] + L"?hostId=other", ids) == -1,
        frame_inside(RECT{50, 100, 160, 143}, RECT{0, 0, 800, 600}),
        !frame_inside(RECT{420, 100, 590, 143}, frame),
        exact_link_payload(link.c_str(), (link.size() + 1) * sizeof(wchar_t), link),
        !exact_link_payload(link.c_str(), link.size() * sizeof(wchar_t), link),
        !exact_link_payload(different_link.c_str(), (different_link.size() + 1) * sizeof(wchar_t), link),
        !exact_link_payload(suffixed_link.c_str(), (suffixed_link.size() + 1) * sizeof(wchar_t), link),
        composer_container(RECT{250, 460, 650, 570}, frame, input, send),
        !composer_container(RECT{200, 100, 800, 600}, frame, input, send),
        !composer_container(RECT{250, 460, 585, 570}, frame, input, send),
        marks_current_page(L"checked=true;current=page;required=false"),
        !marks_current_page(L"something=current=page"),
        !marks_current_page(L"label=hello\\;current=page"),
        !marks_current_page(L"current=location")
    };
    for (bool passed : results) if (!passed) return false;
    std::cout << "{\"passed\":true,\"cases\":" << results.size() << "}\n";
    return true;
}

std::uint64_t utc_millis() {
    FILETIME now{};
    GetSystemTimePreciseAsFileTime(&now);
    ULARGE_INTEGER ticks{};
    ticks.LowPart = now.dwLowDateTime;
    ticks.HighPart = now.dwHighDateTime;
    return (ticks.QuadPart - 116444736000000000ULL) / 10000;
}

bool in_composer(RECT item, RECT host, bool edit) {
    const auto width = host.right - host.left;
    const auto height = host.bottom - host.top;
    return width >= 400 && height >= 360 && item.left >= host.left + width / 5 && item.right <= host.right &&
        item.top >= host.top + 2 * height / 3 && item.bottom <= host.bottom && item.right > item.left &&
        item.bottom > item.top && (edit ? item.right - item.left >= 100 : item.right - item.left <= 180);
}

bool under_chat_main(IUIAutomationTreeWalker* walk, IUIAutomationElement* element) {
    ComPtr<IUIAutomationElement> current = element;
    for (int depth = 0; depth < 12 && current; ++depth) {
        BSTR role = nullptr;
        if (FAILED(current->get_CurrentAriaRole(&role))) return false;
        const bool main = role && !wcscmp(role, L"main");
        const bool excluded = role && (!wcscmp(role, L"dialog") || !wcscmp(role, L"alertdialog") ||
            !wcscmp(role, L"navigation") || !wcscmp(role, L"complementary"));
        SysFreeString(role);
        if (excluded) return false;
        if (main) return true;
        ComPtr<IUIAutomationElement> up;
        if (FAILED(walk->GetParentElement(current.Get(), &up))) return false;
        current = std::move(up);
    }
    return false;
}

bool same_composer(IUIAutomation3* api, IUIAutomationTreeWalker* walk, Scope& scope,
    IUIAutomationElement* field, IUIAutomationElement* button) {
    RECT frame{}, edit{}, send{};
    if (!GetWindowRect(scope.window, &frame) || FAILED(field->get_CurrentBoundingRectangle(&edit)) ||
        FAILED(button->get_CurrentBoundingRectangle(&send))) return false;

    std::array<ComPtr<IUIAutomationElement>, 8> button_chain;
    ComPtr<IUIAutomationElement> parent = button;
    for (auto& node : button_chain) {
        if (FAILED(walk->GetParentElement(parent.Get(), &node))) return false;
        if (!node) break;
        parent = node;
    }
    parent = field;
    for (int depth = 0; depth < 8; ++depth) {
        ComPtr<IUIAutomationElement> up;
        if (FAILED(walk->GetParentElement(parent.Get(), &up)) || !up) return false;
        CONTROLTYPEID type = 0;
        RECT bounds{};
        if (FAILED(up->get_CurrentControlType(&type)) || type == UIA_DocumentControlTypeId || type == UIA_WindowControlTypeId) return false;
        if ((type == UIA_GroupControlTypeId || type == UIA_PaneControlTypeId || type == UIA_CustomControlTypeId) &&
            SUCCEEDED(up->get_CurrentBoundingRectangle(&bounds)) && composer_container(bounds, frame, edit, send)) {
            for (const auto& node : button_chain) if (same_element(api, up.Get(), node.Get())) return true;
        }
        parent = std::move(up);
    }
    return false;
}

bool exact_current_link(Scope& scope, std::wstring_view expected) {
    for (int key : {VK_SHIFT, VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN}) {
        if (GetAsyncKeyState(key) & 0x8000) return false;
    }
    if (!scope.valid()) return false;
    const auto prior = GetClipboardSequenceNumber();
    INPUT copy[6]{};
    constexpr std::array<WORD, 6> keys{VK_CONTROL, VK_MENU, 'L', 'L', VK_MENU, VK_CONTROL};
    for (size_t index = 0; index < keys.size(); ++index) {
        copy[index].type = INPUT_KEYBOARD;
        copy[index].ki.wVk = keys[index];
        if (index >= 3) copy[index].ki.dwFlags = KEYEVENTF_KEYUP;
    }
    if (SendInput(static_cast<UINT>(std::size(copy)), copy, sizeof(copy[0])) != std::size(copy)) return false;

    const auto owned_clipboard = [&scope] {
        DWORD owner = 0;
        const HWND window = GetClipboardOwner();
        return window && GetWindowThreadProcessId(window, &owner) && owner == scope.pid;
    };
    for (int attempt = 0; attempt < 30 && scope.valid(); ++attempt) {
        const auto sequence = GetClipboardSequenceNumber();
        if (sequence != prior && owned_clipboard() && OpenClipboard(nullptr)) {
            bool readable = false, exact = false;
            if (sequence == GetClipboardSequenceNumber() && owned_clipboard()) {
                const HANDLE data = GetClipboardData(CF_UNICODETEXT);
                if (data) {
                    const auto* raw = static_cast<const wchar_t*>(GlobalLock(data));
                    if (raw) {
                        readable = true;
                        exact = exact_link_payload(raw, GlobalSize(data), expected);
                        GlobalUnlock(data);
                    }
                }
            }
            CloseClipboard();
            if (readable) return exact && scope.valid();
        }
        Sleep(25);
    }
    return false;
}

bool exact_value(IUIAutomationValuePattern* field, std::wstring_view expected) {
    BSTR observed = nullptr;
    const bool success = SUCCEEDED(field->get_CurrentValue(&observed));
    const bool exact = success && (observed ? std::wstring_view(observed, SysStringLen(observed)) == expected : expected.empty());
    SysFreeString(observed);
    return exact;
}

int send_denied(const char* reason) {
    std::cout << "{\"submitted\":false,\"invoked\":false,\"state\":\"not-invoked\",\"reason\":\""
        << reason << "\"}\n";
    return 6;
}

ComPtr<IUIAutomationElement> composer_control(IUIAutomation3* api, Scope& scope, IUIAutomationElement* root,
    CONTROLTYPEID type, bool edit) {
    VARIANT value{};
    value.vt = VT_I4;
    value.lVal = type;
    ComPtr<IUIAutomationCondition> condition;
    ComPtr<IUIAutomationElementArray> controls;
    int count = 0;
    RECT host{};
    if (!GetWindowRect(scope.window, &host) || FAILED(api->CreatePropertyCondition(UIA_ControlTypePropertyId,
        value, &condition))) return {};
    if (!edit) {
        constexpr std::array names{L"发送", L"发送消息", L"发送提示", L"傳送", L"傳送訊息", L"Send", L"Send message", L"Send prompt"};
        std::array<ComPtr<IUIAutomationCondition>, names.size()> named;
        std::array<IUIAutomationCondition*, names.size()> raw{};
        for (size_t i = 0; i < names.size(); ++i) {
            value.vt = VT_BSTR;
            value.bstrVal = SysAllocString(names[i]);
            const auto made = value.bstrVal ? api->CreatePropertyCondition(UIA_NamePropertyId, value, &named[i]) : E_OUTOFMEMORY;
            VariantClear(&value);
            if (FAILED(made)) return {};
            raw[i] = named[i].Get();
        }
        ComPtr<IUIAutomationCondition> label, both;
        if (FAILED(api->CreateOrConditionFromNativeArray(raw.data(), static_cast<int>(raw.size()), &label)) ||
            FAILED(api->CreateAndCondition(condition.Get(), label.Get(), &both))) return {};
        condition = both;
    }
    if (FAILED(root->FindAll(TreeScope_Descendants, condition.Get(), &controls)) ||
        !controls || FAILED(controls->get_Length(&count)) || count > 16) return {};
    ComPtr<IUIAutomationElement> result;
    for (int index = 0; index < count; ++index) {
        ComPtr<IUIAutomationElement> element;
        BOOL offscreen = TRUE, enabled = FALSE;
        RECT box{};
        int pid = 0;
        if (FAILED(controls->GetElement(index, &element)) || !element ||
            FAILED(element->get_CurrentProcessId(&pid)) || static_cast<DWORD>(pid) != scope.pid ||
            FAILED(element->get_CurrentBoundingRectangle(&box)) || !in_composer(box, host, edit) ||
            FAILED(element->get_CurrentIsOffscreen(&offscreen)) || offscreen ||
            FAILED(element->get_CurrentIsEnabled(&enabled)) || !enabled) continue;
        if (result) return {};
        result = element;
    }
    return result;
}

int send_synthetic(IUIAutomation3* api, Scope& scope, const std::wstring& id_a) {
    constexpr wchar_t prompt[] = L"仅回复 CCV-LIVE-CHECK，不使用工具、不读写文件";
    const auto reference = L"codex://threads/" + id_a;
    ComPtr<IUIAutomationElement> root;
    ComPtr<IUIAutomationTreeWalker> walk;
    ComPtr<IUIAutomationValuePattern> value;
    if (!exact_current_link(scope, reference)) return send_denied("initial-link-unconfirmed");
    if (FAILED(api->ElementFromHandle(scope.window, &root)) || !root ||
        FAILED(api->get_RawViewWalker(&walk)) || !walk) return send_denied("chat-provider-unavailable");
    const auto field = composer_control(api, scope, root.Get(), UIA_EditControlTypeId, true);
    if (!field || !under_chat_main(walk.Get(), field.Get()) ||
        FAILED(field->GetCurrentPatternAs(UIA_ValuePatternId, IID_PPV_ARGS(&value))) || !value)
        return send_denied("chat-editor-unconfirmed");
    if (!exact_current_link(scope, reference) || !exact_value(value.Get(), L"") || !scope.valid())
        return send_denied("chat-or-empty-draft-unconfirmed");

    BSTR input = SysAllocString(prompt);
    const bool staged = input && SUCCEEDED(value->SetValue(input));
    SysFreeString(input);
    const auto send = staged && exact_value(value.Get(), prompt) ?
        composer_control(api, scope, root.Get(), UIA_ButtonControlTypeId, false) : nullptr;
    ComPtr<IUIAutomationInvokePattern> action;
    if (!send || !same_composer(api, walk.Get(), scope, field.Get(), send.Get()) ||
        FAILED(send->GetCurrentPatternAs(UIA_InvokePatternId, IID_PPV_ARGS(&action))) || !action ||
        !exact_current_link(scope, reference) || !exact_value(value.Get(), prompt) || !scope.valid()) {
        if (staged && exact_current_link(scope, reference) && exact_value(value.Get(), prompt) && scope.valid()) {
            BSTR clear = SysAllocStringLen(nullptr, 0);
            if (clear) { value->SetValue(clear); SysFreeString(clear); }
        }
        return send_denied("associated-send-or-active-link-unconfirmed");
    }
    const auto armed = utc_millis();
    const bool submitted = SUCCEEDED(action->Invoke());
    std::cout << "{\"invoked\":true,\"submitted\":" << (submitted ? "true" : "false")
        << ",\"state\":\"" << (submitted ? "invocation-accepted" : "invocation-uncertain") << "\""
        << ",\"armedAtUnixMs\":" << armed << "}\n";
    return submitted ? 0 : 7;
}

int perform(std::wstring_view mode, Scope& scope, int target, const std::array<std::wstring, 2>& ids) {
    const bool action = mode == L"switch" || mode == L"send";
    if (!scope.valid(true, action)) return mode == L"send" ? send_denied("host-scope-changed") : 3;
    ComPtr<IUIAutomation3> api;
    if (FAILED(CoCreateInstance(__uuidof(CUIAutomation8), nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&api))) || !api ||
        FAILED(api->put_AutoSetFocus(FALSE)) || FAILED(api->put_ConnectionTimeout(100)) || FAILED(api->put_TransactionTimeout(450)))
        return mode == L"send" ? send_denied("native-client-unavailable") : 4;
    if (mode == L"send") return target == 0 ? send_synthetic(api.Get(), scope, ids[0]) : send_denied("unsupported-send-target");
    Rows rows = exact_rows(api.Get(), scope, ids);
    const bool authorized = !rows.ambiguous && rows.eligible == 2 && rows.route_proofs == 2 && scope.valid(false, action);
    if (mode == L"verify-active") {
        const int active = authorized ? current_alias(rows) : -1;
        const bool verified = active == target && scope.valid(false, false);
        std::cout << "{\"verified\":" << (verified ? "true" : "false") << ",\"scopedRows\":" << rows.eligible
            << ",\"exactRouteRows\":" << rows.route_proofs << "}\n";
        return verified ? 0 : 5;
    }
    auto& row = rows.matched[target];
    bool invoked = false;
    std::uint64_t invoked_at = 0;
    if (action && authorized && row.action_element && row.action &&
        resolve_route(row.action_element.Get(), ids) == target && scope.valid(false, true)) {
        invoked_at = utc_millis();
        invoked = SUCCEEDED(row.action->Invoke());
    }
    std::cout << "{\"scopedRows\":" << rows.eligible << ",\"exactRouteRows\":" << rows.route_proofs
        << ",\"ambiguous\":" << (rows.ambiguous ? "true" : "false") << ",\"authorized\":" << (authorized ? "true" : "false")
        << ",\"invoked\":" << (invoked ? "true" : "false") << ",\"invokedAtUnixMs\":" << invoked_at << "}\n";
    return (!action && authorized) || invoked ? 0 : 5;
}

}

int wmain(int argc, wchar_t** argv) {
    if (argc == 2 && !wcscmp(argv[1], L"self-test")) return self_test() ? 0 : 1;
    if (argc != 4) return 2;
    const std::wstring_view mode(argv[1]), target(argv[3]);
    if ((mode != L"discover" && mode != L"switch" && mode != L"send" && mode != L"verify-active") || (target != L"A" && target != L"B")) return 2;
    wchar_t* end = nullptr;
    const auto handle = wcstoull(argv[2], &end, 16);
    if (!handle || !end || *end) return 2;
    std::array<std::wstring, 2> ids;
    if (!std::getline(std::wcin, ids[0]) || !std::getline(std::wcin, ids[1]) ||
        !id_is_canonical(ids[0]) || !id_is_canonical(ids[1]) || ids[0] == ids[1]) return 2;
    const HRESULT initialized = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    if (FAILED(initialized)) return mode == L"send" ? send_denied("native-client-unavailable") : 4;
    SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    Scope scope{reinterpret_cast<HWND>(handle)};
    const int result = perform(mode, scope, target == L"A" ? 0 : 1, ids);
    CoUninitialize();
    return result;
}
