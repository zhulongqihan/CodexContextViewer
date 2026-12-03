#include "../../identity/NativeSampler.cpp"
#include <cstdio>

// Exercise UIA runtime-id ancestry against distinct controls with identical
// bounds. A sibling covering the text cannot vouch for the covered control.
bool SyntheticHitProof() {
    if (FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED))) return false;
    bool pass = false;
    HWND host = CreateWindowExW(WS_EX_NOACTIVATE, L"STATIC", L"", WS_POPUP, -30000, -30000, 480, 360,
        nullptr, nullptr, nullptr, nullptr);
    HWND group = CreateWindowW(L"BUTTON", L"Synthetic group", WS_CHILD | WS_VISIBLE | BS_GROUPBOX, 0, 0, 180, 80, host, nullptr, nullptr, nullptr);
    HWND leaf = CreateWindowW(L"STATIC", L"Synthetic fragment", WS_CHILD | WS_VISIBLE, 10, 10, 140, 20, group, nullptr, nullptr, nullptr);
    HWND cover = CreateWindowW(L"BUTTON", L"Synthetic button", WS_CHILD | WS_VISIBLE, 10, 10, 140, 20, group, nullptr, nullptr, nullptr);
    wchar_t foreignTitle[32] = L"Previous synthetic title";
    const bool rejected = ccv_read_chat_title_v1(host, GetCurrentProcessId(), 300, foreignTitle, 32) == 0 &&
        foreignTitle[0] == 0;
    {
        UiaClient uia;
        ComPtr<IUIAutomationElement> root, enclosing, text, other;
        if (host && group && leaf && cover && uia.Ensure() &&
            SUCCEEDED(uia.api->ElementFromHandle(group, &enclosing)) &&
            SUCCEEDED(uia.api->ElementFromHandle(host, &root)) &&
            SUCCEEDED(uia.api->ElementFromHandle(leaf, &text)) &&
            SUCCEEDED(uia.api->ElementFromHandle(cover, &other))) {
            const auto until = GetTickCount64() + 1000;
            pass = rejected && HitOnLeafPath(uia, enclosing.Get(), text.Get(), root.Get(), until) &&
                !HitOnLeafPath(uia, other.Get(), text.Get(), root.Get(), until);
        }
    }
    if (host) DestroyWindow(host);
    CoUninitialize();
    return pass;
}

int main() {
    const RECT frame{-1400, 80, -400, 800}, main{-1100, 120, -400, 800};
    TitleHost original{frame, 11, {12, 13}, 96};
    auto recycled = original;
    recycled.created.dwLowDateTime++;
    auto moved = original;
    moved.frame.left++;
    auto otherThread = original;
    otherThread.thread++;
    wchar_t missing[8] = L"dirty";
    if (!original.Same(original) || original.Same(recycled) || original.Same(moved) || original.Same(otherThread) ||
        ccv_read_chat_title_v1(nullptr, GetCurrentProcessId(), 300, missing, 8) != 0 || missing[0] != 0) {
        std::fputs("A retired or absent window must not leave an earlier title in the output.\n", stderr);
        return 1;
    }
    const RECT header{-1080, 128, -710, 157}, row{-1340, 200, -1120, 228};
    const RECT input{-1080, 695, -710, 730}, overlap{-1130, 128, -1050, 157};
    if (!TitleHeaderBox(header, frame, main, 96) || TitleHeaderBox(input, frame, main, 96) ||
        !TitleSidebarBox(row, frame, main) || TitleSidebarBox(overlap, frame, main) ||
        TitleHeaderBox(overlap, frame, main, 96) ||
        !TitleSelected(false, L"level=1;current=page") || TitleSelected(false, L"current=page-old") ||
        TitleSelected(false, L"notselected=true;current=false") || TitleSelected(false, L"") ||
        TitleSelected(true, L"selected=false") || TitleSelected(false, L"current=page;selected=false") ||
        !TitleSelected(true, L"") || !TitlePair(L"Synthetic chat", L"Synthetic chat", 1, 1) ||
        TitlePair(L"Synthetic chat", L"Different chat", 1, 1) ||
        TitlePair(L"Synthetic chat", L"Synthetic chat", 1, 2) ||
        TitlePair(L"Synthetic chat", L"Synthetic chat", 2, 1) ||
        TitlePair(L"Synthetic chat...", L"Synthetic chat...", 1, 1) ||
        TitlePair(L"Synthetic chat\u2026", L"Synthetic chat\u2026", 1, 1) ||
        TitlePair(L"", L"", 1, 1)) {
        std::fputs("Independent title regions, unique selection and complete names are required.\n", stderr);
        return 1;
    }
    // A left-aligned reply can leave most of the right half blank. Include
    // physical rows that intersect both the left body and its middle lines.
    const int left = static_cast<int>(std::count_if(SamplePoints.begin(), SamplePoints.end(),
        [](POINT point) { return point.x >= 22 && point.x <= 36; }));
    const int middle = static_cast<int>(std::count_if(SamplePoints.begin(), SamplePoints.end(),
        [](POINT point) { return point.x >= 37 && point.x <= 55; }));
    if (left < 3 || middle < 3 || SamplePoints.size() <= 7) {
        std::fprintf(stderr, "Missing left-aligned chat coverage (left=%d, middle=%d, rows=%zu)\n",
            left, middle, SamplePoints.size());
        return 1;
    }
    // The actual chat main can be offset by the sidebar and positioned on a
    // secondary monitor with negative screen coordinates.
    constexpr RECT chatViewport{-1700, 132, -940, 802};
    LONG previousY = chatViewport.top;
    for (POINT location : SamplePoints) {
        const auto point = PointIn(chatViewport, location);
        if (point.x < -1533 || point.x > -1282 || point.y <= previousY || point.y >= 802) {
            std::fputs("Sample points must remain in the proven left-to-middle lane in strict reading order.\n", stderr);
            return 1;
        }
        previousY = point.y;
    }
    // A visible paragraph can occupy the gap between every fixed sample.
    const RECT shortRow{-1610, 152, -1400, 172};
    const RECT belowFold{-1610, 815, -1400, 835};
    POINT center{};
    if (std::any_of(SamplePoints.begin(), SamplePoints.end(), [&](POINT sample) {
            return Contains(shortRow, PointIn(chatViewport, sample));
        }) || !LeafSamplePoint(shortRow, chatViewport, center) || !Contains(shortRow, center) ||
        LeafSamplePoint(belowFold, chatViewport, center) ||
        LeafSamplePoint(RECT{-1500,155,-1500,174}, chatViewport, center)) {
        std::fputs("Only positioned text intersecting the chat viewport may supply a sample.\n", stderr);
        return 1;
    }
    const RECT adjacent{-1400, 153, -1330, 173};
    const RECT unrelated{-1375, 153, -1300, 173};
    const RECT nextLine{-1400, 179, -1330, 199};
    if (!AdjacentInlineBoxes(shortRow, adjacent) || AdjacentInlineBoxes(shortRow, unrelated) ||
        AdjacentInlineBoxes(shortRow, nextLine) || !SyntheticHitProof()) {
        std::fputs("Inline ranges must share a line and an unobstructed ancestry.\n", stderr);
        return 1;
    }
    const std::wstring linkedSentence = L"Two visible words link the independent readings to a confirmed source.";
    if (SubstantiveProse(linkedSentence, false) || !SubstantiveProse(linkedSentence, true) ||
        SubstantiveProse(L"small", true)) {
        std::fputs("A lone link or short run must not provide a body fragment.\n", stderr);
        return 1;
    }
    std::puts("Native sampling point plan covers the left and middle chat body in vertical order.");
}
