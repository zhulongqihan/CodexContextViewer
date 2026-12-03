#include <Windows.h>
#include <appmodel.h>
#include <dwmapi.h>
#pragma comment(lib, "dwmapi.lib")
#include <UIAutomation.h>
#include <wrl/client.h>
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cwctype>
#include <string>
#include <utility>
#include <vector>

namespace {
using Microsoft::WRL::ComPtr;

constexpr int MaxParts = 7;
constexpr int MaxUnits = 4096;
constexpr int PartCapacity = MaxUnits + 1;
constexpr int MinSubstantiveUnits = 20;
constexpr int TargetParts = 3;
// Window-relative points locate the main region, without reading any text.
constexpr std::array<POINT, 5> MainSearchPoints{{{68, 47}, {75, 31}, {62, 62}, {80, 49}, {54, 52}}};
// Visit the left and middle of the proven chat viewport in reading order.
constexpr std::array<POINT, 12> SamplePoints{{
    {53, 7}, {35, 14}, {45, 21}, {28, 28}, {54, 36}, {41, 44},
    {33, 52}, {47, 60}, {25, 68}, {55, 76}, {38, 84}, {32, 92},
}};

enum Result {
    Ok = 0, ClientUnavailable, HostUnavailable, ViewportUnproven, InsufficientParts,
    ProviderFailed, ScopeChanged, RangeOrderUnproven, BudgetExceeded
};

struct WindowDpi {
    DPI_AWARENESS_CONTEXT prior = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    ~WindowDpi() { if (prior) SetThreadDpiAwarenessContext(prior); }
};

struct UiaClient {
    ComPtr<IUIAutomation3> api;
    ComPtr<IUIAutomationTreeWalker> documents;
    ComPtr<IUIAutomationTreeWalker> scope;
    ComPtr<IUIAutomationCacheRequest> hitCache;
    ComPtr<IUIAutomationCondition> mainRole, visibleText, visibleDocument;

    bool Ensure() {
        if (api) return true;
        UiaClient ready;
        if (FAILED(CoCreateInstance(__uuidof(CUIAutomation8), nullptr, CLSCTX_INPROC_SERVER,
                IID_PPV_ARGS(&ready.api))) ||
            FAILED(ready.api->put_AutoSetFocus(FALSE)) ||
            FAILED(ready.api->put_ConnectionTimeout(80)) ||
            FAILED(ready.api->put_TransactionTimeout(100))) return false;

        auto control = [&](auto id) {
            VARIANT value{};
            value.vt = VT_I4;
            value.lVal = id;
            ComPtr<IUIAutomationCondition> condition;
            ready.api->CreatePropertyCondition(UIA_ControlTypePropertyId, value, &condition);
            return condition;
        };
        auto role = [&](const wchar_t* name) {
            VARIANT value{};
            value.vt = VT_BSTR;
            value.bstrVal = SysAllocString(name);
            ComPtr<IUIAutomationCondition> condition;
            if (value.bstrVal) ready.api->CreatePropertyCondition(UIA_AriaRolePropertyId, value, &condition);
            VariantClear(&value);
            return condition;
        };

        ready.mainRole = role(L"main");
        auto textType = control(UIA_TextControlTypeId);
        auto hyperlink = control(UIA_HyperlinkControlTypeId);
        ComPtr<IUIAutomationCondition> textOrLink;
        VARIANT visible{};
        visible.vt = VT_BOOL;
        visible.boolVal = VARIANT_FALSE;
        ComPtr<IUIAutomationCondition> onscreen;
        if (!ready.mainRole || !textType || !hyperlink ||
            FAILED(ready.api->CreateOrCondition(textType.Get(), hyperlink.Get(), &textOrLink)) ||
            FAILED(ready.api->CreatePropertyCondition(UIA_IsOffscreenPropertyId, visible, &onscreen)) ||
            FAILED(ready.api->CreateAndCondition(textOrLink.Get(), onscreen.Get(), &ready.visibleText))) return false;
        auto documentCondition = control(UIA_DocumentControlTypeId);
        const std::array<ComPtr<IUIAutomationCondition>, 12> scopeBoundaries{
            ready.mainRole,
            control(UIA_EditControlTypeId), control(UIA_ToolBarControlTypeId), control(UIA_ButtonControlTypeId),
            control(UIA_MenuControlTypeId), role(L"textbox"), role(L"navigation"), role(L"dialog"),
            role(L"complementary"), role(L"status"), role(L"toolbar"), role(L"menu")
        };
        std::array<IUIAutomationCondition*, scopeBoundaries.size()> raw{};
        std::transform(scopeBoundaries.begin(), scopeBoundaries.end(), raw.begin(), [](const auto& entry) { return entry.Get(); });
        ComPtr<IUIAutomationCondition> scopeCondition;
        if (!documentCondition || std::find(raw.begin(), raw.end(), nullptr) != raw.end() ||
            FAILED(ready.api->CreateAndCondition(documentCondition.Get(), onscreen.Get(), &ready.visibleDocument)) ||
            FAILED(ready.api->CreateOrConditionFromNativeArray(raw.data(), static_cast<int>(raw.size()), &scopeCondition)) ||
            FAILED(ready.api->CreateTreeWalker(documentCondition.Get(), &ready.documents)) ||
            FAILED(ready.api->CreateTreeWalker(scopeCondition.Get(), &ready.scope)) ||
            FAILED(ready.api->CreateCacheRequest(&ready.hitCache)) ||
            FAILED(ready.hitCache->put_TreeScope(TreeScope_Element))) return false;
        for (auto property : {UIA_ControlTypePropertyId, UIA_ProcessIdPropertyId, UIA_IsOffscreenPropertyId, UIA_BoundingRectanglePropertyId})
            if (FAILED(ready.hitCache->AddProperty(property))) return false;
        *this = std::move(ready);
        return true;
    }
};

// The managed worker has one MTA dispatch thread. Reuse the native COM client
// across requests and release it explicitly from that thread at shutdown.
UiaClient* client = nullptr;

struct Widgets {
    HWND host;
    DWORD pid;
    HWND widget = nullptr;
    int count = 0;
};

BOOL CALLBACK CollectWidget(HWND child, LPARAM context) {
    auto& selection = *reinterpret_cast<Widgets*>(context);
    wchar_t name[64]{};
    DWORD process = 0;
    if (GetAncestor(child, GA_ROOT) != selection.host || !IsWindowVisible(child) ||
        !GetWindowThreadProcessId(child, &process) || process != selection.pid ||
        !GetClassNameW(child, name, static_cast<int>(std::size(name))) ||
        wcscmp(name, L"Chrome_RenderWidgetHostHWND") != 0) return TRUE;
    selection.widget = child;
    return ++selection.count < 2;
}

bool SameElement(UiaClient& uia, IUIAutomationElement* left, IUIAutomationElement* right) {
    BOOL same = FALSE;
    return left && right && SUCCEEDED(uia.api->CompareElements(left, right, &same)) && same;
}

ComPtr<IUIAutomationElement> WidgetDocument(UiaClient& uia, HWND widget) {
    ComPtr<IUIAutomationElement> element;
    if (!widget || FAILED(uia.api->ElementFromHandle(widget, &element)) || !element) return {};
    CONTROLTYPEID type = 0;
    if (FAILED(element->get_CurrentControlType(&type))) return {};
    if (type == UIA_DocumentControlTypeId) return element;

    ComPtr<IUIAutomationTreeWalker> walk;
    ComPtr<IUIAutomationElement> child;
    if (FAILED(uia.api->get_ControlViewWalker(&walk)) ||
        FAILED(walk->GetFirstChildElement(element.Get(), &child)) || !child ||
        FAILED(child->get_CurrentControlType(&type)) || type != UIA_DocumentControlTypeId) return {};
    ComPtr<IUIAutomationElement> sibling;
    if (FAILED(walk->GetNextSiblingElement(child.Get(), &sibling)) || sibling) return {};
    return child;
}

// Some host windows expose the Chromium document directly through their root
// UIA provider, without a visible renderer child HWND. Scope the lookup to the
// verified host. Collecting text still requires a visible, unobstructed range.
Result FindHostDocument(UiaClient& uia, HWND host, DWORD pid, ComPtr<IUIAutomationElement>& document) {
    ComPtr<IUIAutomationElement> root;
    if (FAILED(uia.api->ElementFromHandle(host, &root)) || !root) return ProviderFailed;
    int process = 0;
    BOOL offscreen = TRUE;
    if (FAILED(root->get_CurrentProcessId(&process)) || static_cast<DWORD>(process) != pid ||
        FAILED(root->get_CurrentIsOffscreen(&offscreen)) || offscreen) return ViewportUnproven;
    ComPtr<IUIAutomationElementArray> documents;
    int count = 0;
    if (FAILED(root->FindAll(TreeScope_Subtree, uia.visibleDocument.Get(), &documents)) || !documents ||
        FAILED(documents->get_Length(&count))) return ProviderFailed;
    if (count > 1) return ViewportUnproven;
    if (count == 0) return Ok;
    if (FAILED(documents->GetElement(0, &document)) || !document ||
        FAILED(document->get_CurrentProcessId(&process)) || static_cast<DWORD>(process) != pid) return ViewportUnproven;
    return Ok;
}

bool IsPointInWindow(HWND host, POINT point) {
    return GetAncestor(WindowFromPoint(point), GA_ROOT) == host;
}

bool Contains(RECT box, POINT point) {
    return point.x >= box.left && point.x < box.right && point.y >= box.top && point.y < box.bottom;
}

bool SubstantiveProse(const std::wstring& text, bool includesTextLeaf) {
    return includesTextLeaf && std::count_if(text.begin(), text.end(), [](wchar_t ch) {
        return !iswspace(ch);
    }) >= MinSubstantiveUnits;
}
bool AdjacentInlineBoxes(RECT a, RECT b) {
    const LONG overlap = (std::min)(a.bottom, b.bottom) - (std::max)(a.top, b.top);
    return overlap > 0 && overlap * 4 >= (std::max)(a.bottom-a.top, b.bottom-b.top) * 3 &&
        b.left >= a.right - 2 && b.left <= a.right + 2;
}

bool LeafSamplePoint(RECT leaf, RECT viewport, POINT& point) {
    RECT visible{};
    if (!IntersectRect(&visible, &leaf, &viewport)) return false;
    point = {visible.left + (visible.right - visible.left) / 2, visible.top + (visible.bottom - visible.top) / 2};
    return true;
}

// Chromium may return an enclosing layout group even over a real text range.
// Only accept that group if it is on this leaf's own path to the proven document.
bool HitOnLeafPath(UiaClient& uia, IUIAutomationElement* hit, IUIAutomationElement* leaf,
    IUIAutomationElement* document, ULONGLONG deadline) {
    if (SameElement(uia, hit, leaf) || SameElement(uia, hit, document)) return true;
    if (GetTickCount64() >= deadline) return false;
    VARIANT id{};
    id.vt = VT_ARRAY | VT_I4;
    if (FAILED(hit->GetRuntimeId(&id.parray)) || !id.parray) return false;
    ComPtr<IUIAutomationCondition> exactHit;
    auto hr = uia.api->CreatePropertyCondition(UIA_RuntimeIdPropertyId, id, &exactHit);
    VariantClear(&id);
    ComPtr<IUIAutomationTreeWalker> path;
    ComPtr<IUIAutomationElement> ancestor;
    return SUCCEEDED(hr) && SUCCEEDED(uia.api->CreateTreeWalker(exactHit.Get(), &path)) &&
        SUCCEEDED(path->NormalizeElement(leaf, &ancestor)) && SameElement(uia, ancestor.Get(), hit);
}

bool IsVisibleHit(IUIAutomationElement* hit, DWORD pid, POINT point) {
    int process = 0;
    BOOL offscreen = TRUE;
    RECT bounds{};
    return SUCCEEDED(hit->get_CachedProcessId(&process)) && static_cast<DWORD>(process) == pid &&
        SUCCEEDED(hit->get_CachedIsOffscreen(&offscreen)) && !offscreen &&
        SUCCEEDED(hit->get_CachedBoundingRectangle(&bounds)) && Contains(bounds, point);
}

POINT PointIn(RECT bounds, POINT percent) {
    return {bounds.left + (bounds.right - bounds.left) * percent.x / 100,
            bounds.top + (bounds.bottom - bounds.top) * percent.y / 100};
}

bool IsMainRegion(IUIAutomationElement* element) {
    BSTR role = nullptr;
    const bool isMain = SUCCEEDED(element->get_CurrentAriaRole(&role)) && role && wcscmp(role, L"main") == 0;
    SysFreeString(role);
    return isMain;
}

bool RangeInside(IUIAutomationTextRange* range, RECT viewport, const POINT* hit = nullptr) {
    SAFEARRAY* boxes = nullptr;
    if (FAILED(range->GetBoundingRectangles(&boxes)) || !boxes) return false;
    double* data = nullptr;
    bool inside = false;
    bool coversHit = false;
    if (SafeArrayGetDim(boxes) == 1 && boxes->rgsabound[0].cElements > 0 &&
        boxes->rgsabound[0].cElements <= 64 && boxes->rgsabound[0].cElements % 4 == 0 &&
        SUCCEEDED(SafeArrayAccessData(boxes, reinterpret_cast<void**>(&data)))) {
        inside = true;
        for (ULONG i = 0; i < boxes->rgsabound[0].cElements; i += 4) {
            const auto [x, y, width, height] = std::array<double, 4>{data[i], data[i + 1], data[i + 2], data[i + 3]};
            if (!std::isfinite(x) || !std::isfinite(y) || !std::isfinite(width) || !std::isfinite(height) ||
                width < 0 || height <= 0 || x < viewport.left - 1 || x + width > viewport.right + 1 ||
                y < viewport.top - 1 || y + height > viewport.bottom + 1) {
                inside = false;
                break;
            }
            if (hit && hit->y >= y - 1 && hit->y <= y + height + 1) coversHit = true;
        }
        SafeArrayUnaccessData(boxes);
    }
    SafeArrayDestroy(boxes);
    return inside && (!hit || coversHit);
}

bool Within(IUIAutomationTextRange* inner, IUIAutomationTextRange* outer) {
    int starts = -1, ends = 1;
    return SUCCEEDED(inner->CompareEndpoints(TextPatternRangeEndpoint_Start, outer,
            TextPatternRangeEndpoint_Start, &starts)) && starts >= 0 &&
        SUCCEEDED(inner->CompareEndpoints(TextPatternRangeEndpoint_End, outer, TextPatternRangeEndpoint_End, &ends)) && ends <= 0;
}

template<typename Observe>
void ForEachPositionedLine(IUIAutomationTextRange* leaf, RECT viewport, const POINT* point, ULONGLONG deadline, Observe observe) {
    ComPtr<IUIAutomationTextRange> cursor;
    if (FAILED(leaf->Clone(&cursor)) ||
        FAILED(cursor->MoveEndpointByRange(TextPatternRangeEndpoint_End, leaf, TextPatternRangeEndpoint_Start))) return;
    // Inspect only positioned child lines. On this provider the document's
    // position-based range can be the outer embedded-object marker.
    for (int i = 0; i < 8 && GetTickCount64() < deadline; ++i) {
        ComPtr<IUIAutomationTextRange> line;
        if (FAILED(cursor->Clone(&line)) || FAILED(line->ExpandToEnclosingUnit(TextUnit_Line))) return;
        int starts = 0, ends = 0, advanced = 0;
        if (FAILED(line->CompareEndpoints(TextPatternRangeEndpoint_Start, leaf, TextPatternRangeEndpoint_Start, &starts)) ||
            FAILED(line->CompareEndpoints(TextPatternRangeEndpoint_End, leaf, TextPatternRangeEndpoint_End, &ends)) ||
            (starts < 0 && FAILED(line->MoveEndpointByRange(TextPatternRangeEndpoint_Start, leaf, TextPatternRangeEndpoint_Start))) ||
            (ends > 0 && FAILED(line->MoveEndpointByRange(TextPatternRangeEndpoint_End, leaf, TextPatternRangeEndpoint_End))) ||
            FAILED(line->CompareEndpoints(TextPatternRangeEndpoint_End, cursor.Get(), TextPatternRangeEndpoint_End, &advanced)) ||
            advanced <= 0) return;
        if (RangeInside(line.Get(), viewport, point) && !observe(line)) return;
        if (ends >= 0 ||
            FAILED(cursor->MoveEndpointByRange(TextPatternRangeEndpoint_Start, line.Get(), TextPatternRangeEndpoint_End)) ||
            FAILED(cursor->MoveEndpointByRange(TextPatternRangeEndpoint_End, line.Get(), TextPatternRangeEndpoint_End))) return;
    }
}

std::wstring Text(IUIAutomationTextRange* range, bool inlinePiece = false) {
    BSTR text = nullptr;
    std::wstring value;
    if (SUCCEEDED(range->GetText(PartCapacity, &text)) && text && SysStringLen(text) <= MaxUnits)
        value.assign(text, SysStringLen(text));
    SysFreeString(text);
    if (value.find_first_of(L"\uFFFC\u0000", 0, 2) != std::wstring::npos ||
        std::count_if(value.begin(), value.end(), [](wchar_t ch) { return !iswspace(ch); }) < (inlinePiece ? 1 : MinSubstantiveUnits)) return {};
    return value;
}

bool Token(IUIAutomationElement* document, RECT viewport, std::uint64_t& result) {
    SAFEARRAY* id = nullptr;
    if (FAILED(document->GetRuntimeId(&id)) || !id) return false;
    LONG* data = nullptr;
    result = 14695981039346656037ULL;
    auto mix = [&](LONG item) { result = (result ^ static_cast<std::uint32_t>(item)) * 1099511628211ULL; };
    bool valid = SafeArrayGetDim(id) == 1 && id->rgsabound[0].cElements > 0 && id->rgsabound[0].cElements <= 64 &&
        SUCCEEDED(SafeArrayAccessData(id, reinterpret_cast<void**>(&data)));
    if (valid) {
        for (ULONG i = 0; i < id->rgsabound[0].cElements; ++i) mix(data[i]);
        SafeArrayUnaccessData(id);
        for (LONG edge : {viewport.left, viewport.top, viewport.right, viewport.bottom}) mix(edge);
    }
    SafeArrayDestroy(id);
    return valid;
}

Result Read(HWND host, DWORD pid, int budgetMs, wchar_t* output, int* lengths, int& count, std::uint64_t& token,
    std::uint32_t& lineMask, int* stats) {
    const auto deadline = GetTickCount64() + static_cast<unsigned>(budgetMs);
    const WindowDpi dpi;
    RECT hostBounds{};
    DWORD observed = 0;
    if (!dpi.prior || !IsWindowVisible(host) || IsIconic(host) || GetAncestor(host, GA_ROOT) != host ||
        !GetWindowThreadProcessId(host, &observed) || observed != pid || !GetWindowRect(host, &hostBounds))
        return HostUnavailable;
    const LONG width = hostBounds.right - hostBounds.left, height = hostBounds.bottom - hostBounds.top;
    if (width < 400 || height < 360) return ViewportUnproven;

    if (!client) client = new UiaClient;
    if (!client->Ensure()) return ClientUnavailable;
    auto& uia = *client;
    Widgets widgets{host, pid};
    EnumChildWindows(host, CollectWidget, reinterpret_cast<LPARAM>(&widgets));
    if (widgets.count > 1) return ViewportUnproven;
    auto rendererDoc = WidgetDocument(uia, widgets.widget);
    if (!rendererDoc) {
        const auto status = FindHostDocument(uia, host, pid, rendererDoc);
        if (status == ViewportUnproven) return status;
        // A provider without a document query can still prove a main region
        // from unobstructed points through the existing screen path below.
        if (GetTickCount64() >= deadline) return BudgetExceeded;
    }

    ComPtr<IUIAutomationElement> main, document;
    ComPtr<IUIAutomationTextPattern> pattern;
    ComPtr<IUIAutomationTextRange> previous;
    ComPtr<IUIAutomationTextRange> firstLeaf;
    RECT mainBounds{};
    RECT viewport{};
    const RECT lane{hostBounds.left, hostBounds.top + height * 16 / 100,
                    hostBounds.right, hostBounds.top + height * 83 / 100};
    // A sparse chat may leave all fixed points on layout containers. Resolve
    // its unique main from the host renderer before asking the screen for hits.
    if (rendererDoc) {
        ComPtr<IUIAutomationElementArray> mains;
        int n = 0;
        if (SUCCEEDED(rendererDoc->FindAll(TreeScope_Descendants, uia.mainRole.Get(), &mains)) && mains &&
            SUCCEEDED(mains->get_Length(&n))) {
            if (n > 1) return ViewportUnproven;
            ComPtr<IUIAutomationElement> found;
            if (n == 1 && SUCCEEDED(mains->GetElement(0, &found)) && found &&
                SUCCEEDED(found->get_CurrentBoundingRectangle(&mainBounds)) && IntersectRect(&viewport, &lane, &mainBounds)) {
                main = std::move(found);
                // The fixed chat header has a logical height. A percentage of a
                // tall window discarded entire visible replies near the top.
                RECT chatBody = mainBounds;
                chatBody.top += MulDiv(64, GetDpiForWindow(host), 96);
                chatBody.bottom = (std::min)(chatBody.bottom, lane.bottom);
                if (!IntersectRect(&viewport, &hostBounds, &chatBody)) return ViewportUnproven;
            }
        }
    }
    for (POINT location : MainSearchPoints) {
        if (main) break;
        if (GetTickCount64() >= deadline) return BudgetExceeded;
        const auto point = PointIn(hostBounds, location);
        if (!IsPointInWindow(host, point)) continue;
        ComPtr<IUIAutomationElement> hit, candidateMain;
        if (FAILED(uia.api->ElementFromPointBuildCache(point, uia.hitCache.Get(), &hit)) || !hit ||
            !IsVisibleHit(hit.Get(), pid, point) ||
            FAILED(uia.scope->NormalizeElement(hit.Get(), &candidateMain)) || !candidateMain || !IsMainRegion(candidateMain.Get()) ||
            FAILED(candidateMain->get_CurrentBoundingRectangle(&mainBounds)) || !Contains(mainBounds, point) ||
            !IntersectRect(&viewport, &lane, &mainBounds) || !Contains(viewport, point)) continue;
        main = candidateMain;
        break;
    }
    if (!main || FAILED(uia.documents->NormalizeElement(main.Get(), &document)) || !document ||
        (rendererDoc && !SameElement(uia, rendererDoc.Get(), document.Get()))) return ViewportUnproven;
    if (FAILED(document->GetCurrentPatternAs(UIA_TextPatternId, IID_PPV_ARGS(&pattern))) || !pattern)
        return ProviderFailed;

    auto store = [&](const std::wstring& content, bool line) {
        if (line) lineMask |= 1U << count;
        std::copy(content.begin(), content.end(), output + count * PartCapacity);
        lengths[count++] = static_cast<int>(content.size());
    };
    ComPtr<IUIAutomationElementArray> leaves;
    int totalLeaves = 0;
    if (rendererDoc && SUCCEEDED(main->FindAllBuildCache(TreeScope_Descendants, uia.visibleText.Get(),
        uia.hitCache.Get(), &leaves)) && leaves) {
        leaves->get_Length(&totalLeaves);
    }
    struct LeafCandidate { LONG width; int order; POINT point; ComPtr<IUIAutomationElement> element; RECT box; };
    std::vector<LeafCandidate> positioned;
    if (totalLeaves > 0 && totalLeaves <= 512) {
        ComPtr<IUIAutomationTreeWalker> controls;
        int skippedLinkContainers = 0;
        for (int i = 0; i < totalLeaves; ++i) {
            if (GetTickCount64() >= deadline) return BudgetExceeded;
            ComPtr<IUIAutomationElement> element;
            RECT box{};
            POINT point{};
            CONTROLTYPEID type = 0;
            if (FAILED(leaves->GetElement(i, &element)) || !element || FAILED(element->get_CachedControlType(&type)) ||
                FAILED(element->get_CachedBoundingRectangle(&box)) || !LeafSamplePoint(box, viewport, point)) continue;
            if (type == UIA_HyperlinkControlTypeId) {
                // Chromium exposes some inline labels as a hyperlink leaf. A
                // container is redundant with its children and can overlap them.
                ComPtr<IUIAutomationElement> child;
                if (!controls && FAILED(uia.api->get_ControlViewWalker(&controls))) continue;
                if (FAILED(controls->GetFirstChildElement(element.Get(), &child))) continue;
                if (child) { ++skippedLinkContainers; continue; }
            }
            positioned.push_back({box.right - box.left, i - skippedLinkContainers, point, std::move(element), box});
        }
        // Prefer substantial text over the many inline labels of a rendered table.
        // Restore provider order before extracting any ranges.
        if (positioned.size() > 6) {
            std::vector<LeafCandidate> ranked = positioned;
            std::stable_sort(ranked.begin(), ranked.end(), [](const auto& a, const auto& b){ return a.width > b.width; });
            ranked.resize(6);
            std::vector<LeafCandidate> selected;
            for (const auto& leaf : positioned) {
                const bool wanted = std::any_of(ranked.begin(), ranked.end(), [&](const auto& seed) {
                    return leaf.order == seed.order ||
                        (leaf.order + 1 == seed.order && AdjacentInlineBoxes(leaf.box, seed.box)) ||
                        (seed.order + 1 == leaf.order && AdjacentInlineBoxes(seed.box, leaf.box));
                });
                if (wanted) selected.push_back(leaf);
            }
            positioned = std::move(selected);
        }
    }
    ComPtr<IUIAutomationElement> confirmedCover;
    for (int pass = positioned.empty() ? 1 : 0; pass < 2 && count < 2; ++pass) {
        count = 0;
        lineMask = 0;
        previous.Reset();
        firstLeaf.Reset();
        const bool candidates = pass == 0;
        if (!candidates && !IntersectRect(&viewport, &lane, &mainBounds)) return ViewportUnproven;
        std::wstring pendingText;
        ComPtr<IUIAutomationTextRange> pendingLeaf;
        RECT previousBox{};
        int previousOrder = -2;
        bool pendingLine = false;
        bool pendingProse = false;
        auto flush = [&]() {
            if (SubstantiveProse(pendingText, pendingProse)) {
                if (count == 0) firstLeaf = pendingLeaf;
                store(pendingText, pendingLine);
                ++stats[6];
            }
            pendingText.clear();
        };
        for (size_t i = 0; i < (candidates ? positioned.size() : SamplePoints.size()); ++i) {
            if (GetTickCount64() >= deadline) return BudgetExceeded;
            POINT point = candidates ? positioned[i].point : PointIn(viewport, SamplePoints[i]);
            ComPtr<IUIAutomationElement> hit;
            if (candidates) hit = positioned[i].element;
            if (!IsPointInWindow(host, point)) continue;
            ++stats[0];
            ComPtr<IUIAutomationElement> top;
            if (FAILED(uia.api->ElementFromPointBuildCache(point, uia.hitCache.Get(), &top)) || !top ||
                !IsVisibleHit(top.Get(), pid, point)) continue;
            if (!hit) hit = top;
            CONTROLTYPEID hitType = 0;
            if (FAILED(hit->get_CachedControlType(&hitType)) ||
                (hitType != UIA_TextControlTypeId && !(candidates && hitType == UIA_HyperlinkControlTypeId)) ||
                !IsVisibleHit(hit.Get(), pid, point)) continue;
            ++stats[1];
            ComPtr<IUIAutomationElement> hitMain;
            if (FAILED(uia.scope->NormalizeElement(hit.Get(), &hitMain)) || !hitMain) continue;
            if (!SameElement(uia, main.Get(), hitMain.Get())) {
                if (IsMainRegion(hitMain.Get())) return ViewportUnproven;
                continue;
            }
            ++stats[2];
            if (candidates && !SameElement(uia, top.Get(), confirmedCover.Get())) {
                if (HitOnLeafPath(uia, top.Get(), main.Get(), document.Get(), deadline))
                    confirmedCover = top;
                else if (!HitOnLeafPath(uia, top.Get(), hit.Get(), document.Get(), deadline)) continue;
            }
            if (!Contains(viewport, point) || !IsPointInWindow(host, point)) continue;
            ++stats[3];

            ComPtr<IUIAutomationTextRange> leaf;
            if (FAILED(pattern->RangeFromChild(hit.Get(), &leaf)) || !leaf) continue;
            ++stats[4];
            ComPtr<IUIAutomationTextRange> selected;
            bool line = false;
            if (candidates && RangeInside(leaf.Get(), viewport)) selected = leaf;
            if (!selected && rendererDoc) {
                // The current Desktop provider's Document RangeFromPoint can return
                // only an embedded-object marker. Use its hit text leaf when it is
                // already entirely in view, or verify a clipped line against it.
                ComPtr<IUIAutomationTextRange> pointLine;
                if (SUCCEEDED(pattern->RangeFromPoint(point, &pointLine)) && pointLine &&
                    SUCCEEDED(pointLine->ExpandToEnclosingUnit(TextUnit_Line)) &&
                    Within(pointLine.Get(), leaf.Get()) && RangeInside(pointLine.Get(), viewport, &point)) {
                    selected = pointLine;
                    line = true;
                }
            }
            if (!selected && !candidates && RangeInside(leaf.Get(), viewport)) selected = leaf;
            if (!selected) ForEachPositionedLine(leaf.Get(), viewport, &point, deadline, [&](const auto& visible) {
                selected = visible;
                line = true;
                return false;
            });
            if (!selected) continue;
            ++stats[5];
            const bool wholeLeaf = candidates && selected.Get() == leaf.Get();
            // A link contributes only its complete verified text range, joined
            // with ordinary prose. Never use its name, URL or a lone link.
            const bool prose = hitType == UIA_TextControlTypeId;
            if (!prose && !wholeLeaf) continue;
            auto piece = Text(selected.Get(), wholeLeaf);
            if (piece.empty()) continue;
            int order = -1;
            if (previous) {
                BOOL same = FALSE;
                if (FAILED(previous->Compare(selected.Get(), &same))) return RangeOrderUnproven;
                if (same) continue;
                if (FAILED(previous->CompareEndpoints(TextPatternRangeEndpoint_End, selected.Get(),
                        TextPatternRangeEndpoint_Start, &order)) || order > 0) return RangeOrderUnproven;
            }
            // Markdown emphasis and links split a single visible row into short
            // text leaves. Merge only consecutive, validated ranges with no gap.
            if (wholeLeaf && order == 0 && previousOrder + 1 == positioned[i].order &&
                AdjacentInlineBoxes(previousBox, positioned[i].box) && pendingText.size() + piece.size() <= MaxUnits) {
                pendingText += piece;
                pendingProse = pendingProse || prose;
                pendingLine = false;
                pendingLeaf.Reset();
            } else {
                flush();
                if (count == TargetParts) break;
                pendingText = std::move(piece);
                pendingProse = prose;
                pendingLine = line;
                pendingLeaf = leaf;
            }
            previous = selected;
            previousOrder = wholeLeaf ? positioned[i].order : -2;
            if (wholeLeaf) previousBox = positioned[i].box;
            if (!candidates) {
                flush();
                if (count == TargetParts) break;
            }
        }
        flush();

        if (count == 1 && firstLeaf) {
            // A single point can land inside a wrapped paragraph. Use two provider
            // line ranges only if their endpoints and visible geometry prove two
            // separate portions. The matcher still demands their ordered uniqueness.
            count = 0;
            lineMask = 0;
            previous.Reset();
            bool orderProven = true;
            ForEachPositionedLine(firstLeaf.Get(), viewport, nullptr, deadline, [&](const auto& visible) {
                const auto content = Text(visible.Get());
                if (content.empty()) return true;
                if (previous) {
                    int order = 0;
                    orderProven = SUCCEEDED(previous->CompareEndpoints(TextPatternRangeEndpoint_End, visible.Get(),
                        TextPatternRangeEndpoint_Start, &order)) && order <= 0;
                    if (!orderProven) return false;
                }
                store(content, true);
                previous = visible;
                return count < 2;
            });
            if (!orderProven) return RangeOrderUnproven;
        }
    }
    if (GetTickCount64() >= deadline) return BudgetExceeded;
    if (stats[0] == 0) return ViewportUnproven;
    if (count < 2) return InsufficientParts;
    RECT current{}, currentMain{};
    if (!GetWindowRect(host, &current) || !EqualRect(&current, &hostBounds) ||
        FAILED(main->get_CurrentBoundingRectangle(&currentMain)) || !EqualRect(&currentMain, &mainBounds) ||
        !Token(document.Get(), viewport, token))
        return ScopeChanged;
    return GetTickCount64() < deadline ? Ok : BudgetExceeded;
}

// Extract only two application controls. An offscreen button, a second selected
// chat or an incomplete accessible name cannot supply a conversation title.
constexpr size_t MaxTitleUnits = 512;

bool TitleBoxInside(RECT box, RECT frame) {
    return box.right > box.left && box.bottom > box.top && box.left >= frame.left &&
        box.right <= frame.right && box.top >= frame.top && box.bottom <= frame.bottom;
}

bool TitleHeaderBox(RECT box, RECT frame, RECT main, UINT dpi) {
    return TitleBoxInside(box, frame) && box.left >= main.left + MulDiv(8, dpi, 96) &&
        box.right <= main.right && box.top >= main.top && box.bottom <= main.top + MulDiv(64, dpi, 96);
}

bool TitleSidebarBox(RECT box, RECT frame, RECT main) {
    return TitleBoxInside(box, frame) && box.right <= main.left;
}

bool TitleSelected(bool selected, const std::wstring& properties) {
    size_t begin = 0;
    while (begin < properties.size()) {
        const auto end = properties.find(L';', begin);
        const auto count = end == std::wstring::npos ? properties.size() - begin : end - begin;
        if (properties.compare(begin, count, L"current=false") == 0 ||
            properties.compare(begin, count, L"selected=false") == 0) return false;
        if (properties.compare(begin, count, L"current=page") == 0 ||
            properties.compare(begin, count, L"selected=true") == 0) selected = true;
        if (end == std::wstring::npos) break;
        begin = end + 1;
    }
    return selected;
}

bool TitlePair(const std::wstring& a, const std::wstring& b, int headerCount, int selectedCount) {
    return headerCount == 1 && selectedCount == 1 && !a.empty() && a.size() <= MaxTitleUnits && a == b &&
        a.find(L'\u2026') == std::wstring::npos && a.find(L"...") == std::wstring::npos &&
        std::none_of(a.begin(), a.end(), [](wchar_t c) { return c < L' ' || c == 0x7f; }) &&
        std::any_of(a.begin(), a.end(), [](wchar_t c) { return !iswspace(c); });
}

struct TitleHost {
    RECT frame{};
    DWORD thread = 0;
    FILETIME created{};
    UINT dpi = 0;

    bool Same(const TitleHost& other) const {
        return thread == other.thread && CompareFileTime(&created, &other.created) == 0 &&
            EqualRect(&frame, &other.frame) && dpi == other.dpi;
    }
};

bool CheckTitleHost(HWND host, DWORD pid, TitleHost& scope) {
    DWORD observed = 0, cloaked = 0;
    if (!host || !pid || !IsWindowVisible(host) || !IsWindowEnabled(host) || IsIconic(host) ||
        GetAncestor(host, GA_ROOT) != host || GetWindow(host, GW_OWNER) ||
        FAILED(DwmGetWindowAttribute(host, DWMWA_CLOAKED, &cloaked, sizeof(cloaked))) || cloaked ||
        !(scope.thread = GetWindowThreadProcessId(host, &observed)) || observed != pid ||
        !GetWindowRect(host, &scope.frame) || !(scope.dpi = GetDpiForWindow(host))) return false;
    HWND popup = GetLastActivePopup(host);
    if (popup && popup != host && IsWindowVisible(popup)) return false;
    HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!process) return false;
    wchar_t family[128]{}, image[1024]{};
    UINT32 familySize = static_cast<UINT32>(std::size(family));
    DWORD imageSize = static_cast<DWORD>(std::size(image));
    FILETIME exit{}, kernel{}, user{};
    const bool valid = GetPackageFamilyName(process, &familySize, family) == ERROR_SUCCESS &&
        wcscmp(family, L"OpenAI.Codex_2p2nqsd0c76g0") == 0 &&
        QueryFullProcessImageNameW(process, 0, image, &imageSize) && wcsrchr(image, L'\\') &&
        _wcsicmp(wcsrchr(image, L'\\'), L"\\ChatGPT.exe") == 0 &&
        GetProcessTimes(process, &scope.created, &exit, &kernel, &user);
    CloseHandle(process);
    return valid && GetWindowThreadProcessId(host, &observed) == scope.thread && observed == pid;
}

ComPtr<IUIAutomationCondition> TitleCondition(IUIAutomation3* api, PROPERTYID property,
        const wchar_t* value, PropertyConditionFlags flags = PropertyConditionFlags_None) {
    VARIANT v{}; v.vt = VT_BSTR; v.bstrVal = SysAllocString(value);
    ComPtr<IUIAutomationCondition> result;
    if (v.bstrVal) api->CreatePropertyConditionEx(property, v, flags, &result);
    VariantClear(&v);
    return result;
}

ComPtr<IUIAutomationCondition> TitleType(IUIAutomation3* api, CONTROLTYPEID type) {
    VARIANT v{}; v.vt = VT_I4; v.lVal = type;
    ComPtr<IUIAutomationCondition> result;
    api->CreatePropertyCondition(UIA_ControlTypePropertyId, v, &result);
    return result;
}

struct TitleQueries {
    ComPtr<IUIAutomationCondition> document, banner, toolbar, text, activeButton, popup;
    ComPtr<IUIAutomationTreeWalker> parents;
    ComPtr<IUIAutomationCacheRequest> parentProperties;

    bool Ensure(IUIAutomation3* api) {
        if (parents) return true;
        TitleQueries q;
        q.document = TitleType(api, UIA_DocumentControlTypeId);
        q.banner = TitleCondition(api, UIA_AriaRolePropertyId, L"banner");
        q.toolbar = TitleType(api, UIA_ToolBarControlTypeId);
        q.text = TitleType(api, UIA_TextControlTypeId);
        const auto button = TitleType(api, UIA_ButtonControlTypeId);
        const auto current = TitleCondition(api, UIA_AriaPropertiesPropertyId, L"current=page", PropertyConditionFlags_MatchSubstring);
        const auto aria = TitleCondition(api, UIA_AriaPropertiesPropertyId, L"selected=true", PropertyConditionFlags_MatchSubstring);
        VARIANT yes{}; yes.vt = VT_BOOL; yes.boolVal = VARIANT_TRUE;
        VARIANT no{}; no.vt = VT_BOOL; no.boolVal = VARIANT_FALSE;
        ComPtr<IUIAutomationCondition> selection, active, visible, popupRole;
        const auto dialog = TitleCondition(api, UIA_AriaRolePropertyId, L"dialog");
        const auto menu = TitleCondition(api, UIA_AriaRolePropertyId, L"menu");
        const auto alert = TitleCondition(api, UIA_AriaRolePropertyId, L"alertdialog");
        std::array<IUIAutomationCondition*, 3> popupRoles{dialog.Get(), menu.Get(), alert.Get()};
        if (!q.document || !q.banner || !q.toolbar || !q.text || !button || !current || !aria || !dialog || !menu || !alert ||
            FAILED(api->CreatePropertyCondition(UIA_SelectionItemIsSelectedPropertyId, yes, &selection)) ||
            FAILED(api->CreatePropertyCondition(UIA_IsOffscreenPropertyId, no, &visible)) ||
            FAILED(api->CreateOrConditionFromNativeArray(popupRoles.data(), 3, &popupRole)) ||
            FAILED(api->CreateAndCondition(visible.Get(), popupRole.Get(), &q.popup))) return false;
        std::array<IUIAutomationCondition*, 3> choices{current.Get(), aria.Get(), selection.Get()};
        if (FAILED(api->CreateOrConditionFromNativeArray(choices.data(), 3, &active)) ||
            FAILED(api->CreateAndCondition(button.Get(), active.Get(), &q.activeButton)) ||
            FAILED(api->get_ControlViewWalker(&q.parents)) ||
            FAILED(api->CreateCacheRequest(&q.parentProperties)) ||
            FAILED(q.parentProperties->AddProperty(UIA_ControlTypePropertyId)) ||
            FAILED(q.parentProperties->AddProperty(UIA_ProcessIdPropertyId))) return false;
        *this = std::move(q);
        return true;
    }
};

TitleQueries titleQueries;

bool TitleVisible(IUIAutomationElement* e, DWORD pid, RECT& box) {
    int observed = 0;
    BOOL off = TRUE;
    return e && SUCCEEDED(e->get_CurrentProcessId(&observed)) && static_cast<DWORD>(observed) == pid &&
        SUCCEEDED(e->get_CurrentIsOffscreen(&off)) && !off && SUCCEEDED(e->get_CurrentBoundingRectangle(&box));
}

bool TitleButtonSelected(IUIAutomationElement* button) {
    VARIANT v{};
    const bool selected = SUCCEEDED(button->GetCurrentPropertyValueEx(UIA_SelectionItemIsSelectedPropertyId, TRUE, &v)) &&
        v.vt == VT_BOOL && v.boolVal == VARIANT_TRUE;
    VariantClear(&v);
    BSTR attributes = nullptr;
    const bool read = SUCCEEDED(button->get_CurrentAriaProperties(&attributes));
    const bool result = TitleSelected(selected, read && attributes ? attributes : L"");
    SysFreeString(attributes);
    return result;
}

// The active section in the navigation rail also declares current=page. Only a
// selected button inside an actual list item and list can be the chat row.
bool TitleListRow(IUIAutomationElement* button, DWORD pid, ULONGLONG until) {
    ComPtr<IUIAutomationElement> node = button;
    bool item = false;
    for (int i = 0; i < 9 && GetTickCount64() < until; ++i) {
        ComPtr<IUIAutomationElement> parent;
        CONTROLTYPEID type = 0;
        int process = 0;
        if (FAILED(titleQueries.parents->GetParentElementBuildCache(node.Get(), titleQueries.parentProperties.Get(), &parent)) ||
            !parent || FAILED(parent->get_CachedProcessId(&process)) || static_cast<DWORD>(process) != pid ||
            FAILED(parent->get_CachedControlType(&type))) return false;
        if (type == UIA_ListControlTypeId) return item;
        if (type == UIA_ListItemControlTypeId) item = true;
        else if (type != UIA_GroupControlTypeId) return false;
        node = std::move(parent);
    }
    return false;
}

ComPtr<IUIAutomationElement> OneTitleElement(IUIAutomationElement* root, IUIAutomationCondition* condition) {
    ComPtr<IUIAutomationElementArray> all;
    ComPtr<IUIAutomationElement> only;
    int count = 0;
    if (SUCCEEDED(root->FindAll(TreeScope_Descendants, condition, &all)) && all &&
        SUCCEEDED(all->get_Length(&count)) && count == 1) all->GetElement(0, &only);
    return only;
}

bool TitleChildren(IUIAutomationElement* parent, IUIAutomationCondition* condition, TreeScope search,
        ComPtr<IUIAutomationElementArray>& entries, int& count, int limit) {
    return SUCCEEDED(parent->FindAll(search, condition, &entries)) && entries &&
        SUCCEEDED(entries->get_Length(&count)) && count <= limit;
}

std::wstring TitleName(IUIAutomationElement* e) {
    BSTR name = nullptr;
    std::wstring result;
    if (SUCCEEDED(e->get_CurrentName(&name)) && name && SysStringLen(name) <= MaxTitleUnits)
        result.assign(name, SysStringLen(name));
    SysFreeString(name);
    return result;
}

bool ReadChatTitle(HWND host, DWORD pid, ULONGLONG until, wchar_t* output, size_t capacity) {
    const WindowDpi awareness;
    TitleHost before, after;
    if (!awareness.prior || !CheckTitleHost(host, pid, before)) return false;
    if (!client) client = new UiaClient;
    if (!client->Ensure() || !titleQueries.Ensure(client->api.Get()) || GetTickCount64() >= until) return false;
    ComPtr<IUIAutomationElement> root;
    RECT rootBox{}, docBox{};
    if (FAILED(client->api->ElementFromHandle(host, &root)) || !TitleVisible(root.Get(), pid, rootBox)) return false;
    auto doc = OneTitleElement(root.Get(), titleQueries.document.Get());
    if (!TitleVisible(doc.Get(), pid, docBox) || GetTickCount64() >= until) return false;
    auto main = OneTitleElement(doc.Get(), client->mainRole.Get());
    auto banner = OneTitleElement(doc.Get(), titleQueries.banner.Get());
    RECT mainBox{}, bannerBox{};
    if (!TitleVisible(main.Get(), pid, mainBox) || !TitleVisible(banner.Get(), pid, bannerBox) ||
        mainBox.left <= before.frame.left || GetTickCount64() >= until) return false;
    ComPtr<IUIAutomationElement> popup;
    if (FAILED(doc->FindFirst(TreeScope_Descendants, titleQueries.popup.Get(), &popup)) || popup) return false;

    ComPtr<IUIAutomationElementArray> bars, active;
    ComPtr<IUIAutomationElement> header, row;
    int barCount = 0, headerCount = 0, rowCount = 0, activeCount = 0;
    if (!TitleChildren(banner.Get(), titleQueries.toolbar.Get(), TreeScope_Descendants, bars, barCount, 8)) return false;
    for (int i = 0; i < barCount; ++i) {
        if (GetTickCount64() >= until) return false;
        ComPtr<IUIAutomationElement> bar;
        ComPtr<IUIAutomationElementArray> texts;
        int count = 0;
        if (FAILED(bars->GetElement(i, &bar)) || !bar ||
            !TitleChildren(bar.Get(), titleQueries.text.Get(), TreeScope_Children, texts, count, 8)) return false;
        for (int j = 0; j < count; ++j) {
            ComPtr<IUIAutomationElement> text;
            RECT box{};
            if (FAILED(texts->GetElement(j, &text)) || !text) return false;
            if (TitleVisible(text.Get(), pid, box) && TitleHeaderBox(box, before.frame, mainBox, before.dpi)) {
                if (++headerCount != 1) return false;
                header = std::move(text);
            }
        }
    }
    if (!header || GetTickCount64() >= until || !TitleChildren(doc.Get(), titleQueries.activeButton.Get(),
            TreeScope_Descendants, active, activeCount, 24)) return false;
    for (int i = 0; i < activeCount; ++i) {
        if (GetTickCount64() >= until) return false;
        ComPtr<IUIAutomationElement> button;
        RECT box{};
        if (FAILED(active->GetElement(i, &button)) || !button) return false;
        if (TitleVisible(button.Get(), pid, box) && TitleSidebarBox(box, before.frame, mainBox) &&
            TitleButtonSelected(button.Get()) && TitleListRow(button.Get(), pid, until)) {
            if (++rowCount != 1) return false;
            row = std::move(button);
        }
    }
    if (!row || GetTickCount64() >= until) return false;
    const auto a = TitleName(header.Get()), b = TitleName(row.Get());
    if (a.size() >= capacity || !TitlePair(a, b, headerCount, rowCount) || GetTickCount64() >= until) return false;
    RECT headerBox{}, rowBox{}, currentMain{};
    ComPtr<IUIAutomationElement> currentRoot;
    if (!TitleVisible(main.Get(), pid, currentMain) || !EqualRect(&mainBox, &currentMain) ||
        !TitleVisible(header.Get(), pid, headerBox) || !TitleHeaderBox(headerBox, before.frame, mainBox, before.dpi) ||
        !TitleVisible(row.Get(), pid, rowBox) || !TitleSidebarBox(rowBox, before.frame, mainBox) ||
        !TitleButtonSelected(row.Get()) || TitleName(header.Get()) != a || TitleName(row.Get()) != a ||
        FAILED(client->api->ElementFromHandle(host, &currentRoot)) || !SameElement(*client, root.Get(), currentRoot.Get()) ||
        !CheckTitleHost(host, pid, after) || !before.Same(after) || GetTickCount64() >= until) return false;
    std::copy(a.begin(), a.end(), output);
    output[a.size()] = L'\0';
    return true;
}
}

extern "C" __declspec(dllexport) int ccv_read_chat_title_v1(HWND host, DWORD pid, int budgetMs,
    wchar_t* title, int capacity) noexcept {
    if (!title || capacity < 1) return 0;
    title[0] = L'\0';
    if (capacity < 2 || budgetMs < 1 || budgetMs > 2500) return 0;
    try { return ReadChatTitle(host, pid, GetTickCount64() + static_cast<unsigned>(budgetMs), title, capacity) ? 1 : 0; }
    catch (...) { return 0; }
}

extern "C" __declspec(dllexport) int ccv_read_visible_v2(HWND host, DWORD pid, int budgetMs,
    wchar_t* output, int* lengths, int* count, std::uint64_t* token, std::uint32_t* lineMask, int* stats) noexcept {
    if (!output || !lengths || !count || !token || !lineMask || !stats || budgetMs < 1 || budgetMs > 2500) return ProviderFailed;
    *count = 0;
    *token = 0;
    *lineMask = 0;
    try { return Read(host, pid, budgetMs, output, lengths, *count, *token, *lineMask, stats); }
    catch (...) { return ProviderFailed; }
}

extern "C" __declspec(dllexport) void ccv_close_uia() noexcept {
    titleQueries = {};
    delete client;
    client = nullptr;
}
