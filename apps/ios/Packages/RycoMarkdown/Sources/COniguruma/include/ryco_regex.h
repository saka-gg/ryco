#ifndef RYCO_REGEX_H
#define RYCO_REGEX_H

#include <stdbool.h>
#include <stdint.h>

// The part of Oniguruma a TextMate tokenizer needs: "which of these patterns
// matches first, from here on?", asked again and again along one line.
//
// Each regex remembers where it matches next in the string it was last asked
// about. Rules of a grammar share most of their patterns, so nearly every
// question is answered from there instead of by searching the line again.
//
// Not thread safe: use the regexes from one thread at a time.

typedef struct RycoRegex RycoRegex;

/// A UTF-8 pattern, compiled when first searched for.
RycoRegex *_Nonnull ryco_regex_new(const uint8_t *_Nonnull pattern, int32_t length);
/// Whether Oniguruma accepts the pattern. One it rejects never matches.
bool ryco_regex_is_valid(RycoRegex *_Nonnull regex);
void ryco_regex_free(RycoRegex *_Nonnull regex);

/// Searches `string` from byte `start` with every regex and returns the index
/// of the one whose match begins first (of several, the first in the list), or
/// -1.
///
/// `string_id` names the string's contents: calls with the same id must pass
/// the same bytes. `*regions` receives begin and end byte offsets of the match
/// and its groups, `*region_count` pairs, valid until the next call; a group
/// that took no part has -1.
int32_t ryco_regex_search(
    RycoRegex *_Nonnull const *_Nonnull regexes, int32_t count,
    const uint8_t *_Nonnull string, int32_t length, uint64_t string_id, int32_t start,
    const int32_t *_Nullable *_Nonnull regions, int32_t *_Nonnull region_count);

#endif
