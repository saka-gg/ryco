#include "ryco_regex.h"

#include <pthread.h>
#include <stdlib.h>
#include <string.h>

#include "oniguruma/oniguruma.h"

static const int32_t NO_MATCH = INT32_MAX;

struct RycoRegex {
  // Compiled when first asked; a code block uses a fraction of its grammar.
  regex_t *regex;
  uint8_t *pattern;
  int32_t pattern_length;
  OnigRegion *region;
  // \G is where the search starts, so a match says nothing about later searches.
  bool depends_on_start;

  // The last search: in the string `string_id`, the first match at or after
  // `searched_from` begins at `position` and is in `region`.
  uint64_t string_id;
  int32_t searched_from;
  int32_t position;
};

static void initialize(void) {
  OnigEncoding encodings[] = {ONIG_ENCODING_UTF8};
  onig_initialize(encodings, 1);
  // A pattern that backtracks without end counts as "no match" instead of
  // holding up the rest of the code block. Oniguruma's own default is 10 million.
  onig_set_retry_limit_in_match(1000000);
}

static bool contains_g_anchor(const uint8_t *pattern, int32_t length) {
  for (int32_t i = 0; i + 1 < length; i++) {
    if (pattern[i] != '\\') continue;
    if (pattern[i + 1] == 'G') return true;
    i++;
  }
  return false;
}

RycoRegex *ryco_regex_new(const uint8_t *pattern, int32_t length) {
  RycoRegex *regex = calloc(1, sizeof(RycoRegex));
  regex->pattern = malloc((size_t)length + 1);
  memcpy(regex->pattern, pattern, (size_t)length);
  regex->pattern_length = length;
  regex->region = onig_region_new();
  regex->depends_on_start = contains_g_anchor(pattern, length);
  return regex;
}

/// False when Oniguruma rejects the pattern; it then never matches.
static bool compile(RycoRegex *regex) {
  if (regex->pattern == NULL) return regex->regex != NULL;
  static pthread_once_t once = PTHREAD_ONCE_INIT;
  pthread_once(&once, initialize);
  OnigErrorInfo info;
  int status = onig_new(
      &regex->regex, regex->pattern, regex->pattern + regex->pattern_length,
      ONIG_OPTION_CAPTURE_GROUP, ONIG_ENCODING_UTF8, ONIG_SYNTAX_DEFAULT, &info);
  if (status != ONIG_NORMAL) regex->regex = NULL;
  free(regex->pattern);
  regex->pattern = NULL;
  return regex->regex != NULL;
}

bool ryco_regex_is_valid(RycoRegex *regex) { return compile(regex); }

void ryco_regex_free(RycoRegex *regex) {
  if (regex->regex != NULL) onig_free(regex->regex);
  free(regex->pattern);
  onig_region_free(regex->region, 1);
  free(regex);
}

/// Where `regex` matches first at or after `start`; -1 when it does not.
static int32_t next_match(
    RycoRegex *regex, const uint8_t *string, int32_t length, uint64_t string_id, int32_t start) {
  bool is_known = !regex->depends_on_start && regex->string_id == string_id &&
                  start >= regex->searched_from && start <= regex->position;
  if (!is_known) {
    if (!compile(regex)) return -1;
    int position = onig_search(
        regex->regex, string, string + length, string + start, string + length, regex->region,
        ONIG_OPTION_NONE);
    regex->string_id = string_id;
    regex->searched_from = start;
    regex->position = position >= 0 ? position : NO_MATCH;
  }
  return regex->position == NO_MATCH ? -1 : regex->position;
}

int32_t ryco_regex_search(
    RycoRegex *const *regexes, int32_t count, const uint8_t *string, int32_t length,
    uint64_t string_id, int32_t start, const int32_t **regions, int32_t *region_count) {
  // Groups are handed out as pairs; Oniguruma keeps two arrays.
  static _Thread_local int32_t *pairs = NULL;
  static _Thread_local int32_t capacity = 0;

  int32_t best = -1;
  int32_t best_position = length + 1;
  for (int32_t i = 0; i < count; i++) {
    int32_t position = next_match(regexes[i], string, length, string_id, start);
    if (position < 0 || position >= best_position) continue;
    best = i;
    best_position = position;
    if (position == start) break;
  }
  if (best < 0) return -1;

  const OnigRegion *region = regexes[best]->region;
  if (region->num_regs > capacity) {
    capacity = region->num_regs + 16;
    pairs = realloc(pairs, sizeof(int32_t) * 2 * (size_t)capacity);
  }
  for (int32_t i = 0; i < region->num_regs; i++) {
    pairs[2 * i] = region->beg[i];
    pairs[2 * i + 1] = region->end[i];
  }
  *regions = pairs;
  *region_count = region->num_regs;
  return best;
}
