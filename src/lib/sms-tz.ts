// sms_tz (Roezan item 2b, MAR-30): the recipient's zone from the phone's area code, written to the AC contact field
// `sms_tz` so AC's texting automations can hold a text outside 9 AM to 9 PM recipient-local (Theo stages those checks).
// The table is katherine-v5 lib/constants/nanp.ts (Dec 13, 2026), single-zone codes only. A code that spans two zones
// (850, 605, 208, ...), a code with no one zone (867, 600, 622), a toll-free or unknown code, or a non-NANP number is
// "unknown": AC must fail closed on it. Nothing here sends.

export const UNKNOWN = "unknown";

/** SMS_TZ_AC_WRITE_ENABLED, OFF by default: whether registration writes `sms_tz` onto the AC contact. */
export const smsTzWriteEnabled = (env: string | undefined = process.env.SMS_TZ_AC_WRITE_ENABLED) => env === "1" || env === "true";

// Zone -> its area codes (space-separated). Split-zone codes are deliberately absent (SPLIT_CODES below).
const ZONES: Record<string, string> = {
  "America/Vancouver": "236 250 257 604 672 778",
  "America/Edmonton": "368 403 568 587 780 825",
  "America/Regina": "306 474 639",
  "America/Winnipeg": "204 431 584",
  "America/Toronto": "226 249 289 343 365 382 387 416 437 460 519 537 548 613 647 683 705 742 753 905 942 263 354 438 450 468 514 579 819 873",
  "America/Halifax": "428 506 782 851 902",
  "America/Puerto_Rico": "787 939",
  "America/St_Thomas": "340",
  "Pacific/Guam": "671 670",
  "Pacific/Pago_Pago": "684",
  "America/New_York": "201 202 203 207 212 215 216 220 223 229 231 234 239 240 248 260 267 269 272 276 301 302 304 305 313 315 317 321 330 332 336 339 347 351 352 380 386 404 407 410 412 413 419 434 440 443 445 463 470 475 478 484 502 513 516 517 518 540 551 561 567 570 571 585 586 607 609 610 614 616 617 631 646 678 681 689 703 704 706 716 717 718 724 727 732 734 740 743 754 757 762 765 770 772 786 802 803 804 810 813 814 828 838 839 843 845 848 854 856 857 859 860 862 863 864 865 878 904 908 910 914 917 919 929 934 937 941 947 954 959 973 978 980 984 989 324 645 656 679 728 227 252 283 326 329 363 401 436 472 508 582 603 624 640 667 680 686 771 774 781 821 826 835 912 943 948",
  "America/Chicago": "205 210 214 217 218 224 225 228 251 254 256 262 281 309 312 314 316 318 319 320 331 334 337 346 361 402 405 409 414 417 430 432 469 479 501 504 507 512 515 563 573 580 601 608 612 615 618 629 630 636 641 651 660 662 682 708 712 713 715 726 731 737 763 769 773 779 806 815 816 817 830 832 847 870 872 901 903 913 918 920 936 938 940 945 952 956 972 979 985 235 274 327 353 447 457 464 471 483 534 539 557 572 659 730 861 924 975 219 325",
  "America/Denver": "303 307 385 406 435 505 575 719 720 748 801 915 970 983",
  "America/Phoenix": "480 520 602 623",
  "America/Los_Angeles": "206 209 213 253 279 310 323 341 350 360 408 415 424 425 442 503 509 510 530 559 562 564 619 626 628 650 657 661 669 707 714 747 760 805 818 820 831 840 858 909 916 925 949 951 971 357 369 702 725 738 837",
  "America/Anchorage": "907",
  "Pacific/Honolulu": "808",
};

const BY_CODE: ReadonlyMap<string, string> = new Map(Object.entries(ZONES).flatMap(([tz, codes]) => codes.split(" ").map((c) => [c, tz] as const)));

/** The phone's IANA zone (America/New_York, ...) or "unknown". Accepts any spelling of a US/Canada number. */
export function smsTz(phone: string | null | undefined): string {
  const s = String(phone ?? "").trim();
  if (!s || (s.startsWith("+") && !s.startsWith("+1"))) return UNKNOWN;
  let d = s.replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) d = d.slice(1);
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(d)) return UNKNOWN;
  return BY_CODE.get(d.slice(0, 3)) ?? UNKNOWN;
}

/**
 * The codes that must stay "unknown", for the test: katherine-v5's split-zone codes, plus three it maps to one zone
 * that actually span two (Opus review, Dec 13): 807 (NW Ontario is partly Central), 709 and its overlay 879
 * (Labrador is mostly Atlantic), 418 and its overlays 581/367 (Blanc-Sablon is Atlantic).
 */
export const SPLIT_CODES = "807 709 879 418 581 367 208 986 541 458 775 928 701 605 308 620 785 850 448 906 574 812 930 270 364 423 931 606".split(" ");
