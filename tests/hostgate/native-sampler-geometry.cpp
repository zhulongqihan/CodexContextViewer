#include "../../identity/NativeSampler.cpp"
#include <cstdio>

int main() {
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
    std::puts("Native sampling point plan covers the left and middle chat body in vertical order.");
}
