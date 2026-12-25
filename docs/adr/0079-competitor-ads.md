# ADR-0079: Competitors' ads

Date: 2026-12-25. Status: **closed** for competitors' ordinary (commercial) ads in India. No code.

## Question
Can an agent read, by program and by an official route, what a company's competitors advertise in India?

## What the sources say
All pages were read on 2026-12-25, through a tool that reads a page and returns extracts. Quotes are as it returned them; check them on the page before relying on one in law.

### Meta
| What | Page |
|---|---|
| The Ad Library website: "a searchable database of all active ads running across Meta products". So ordinary ads of India can be **looked at** there. Political and social-issue ads also when no longer active, kept 7 years | <https://transparency.meta.com/researchtools/ad-library-tools/> |
| The API: "Ads that did not reach any location in the EU will only return if they are about social issues, elections or politics." The page above adds Brazil and the UK to the EU. **So for India the API gives political and social-issue ads only** | <https://developers.facebook.com/docs/graph-api/reference/ads_archive/> |
| Conditions of the API: "Go through the Facebook Identity Confirmation process", then "create a Facebook Developer account, and agree to our platform terms of service." Calls are rate limited (error 613); no number is given. The page is from 2019 | <https://about.fb.com/news/2019/03/a-better-way-to-learn-about-ads/> |
| Reading the website by program: "You will not engage in Automated Data Collection without first obtaining Meta's express written permission" | <https://www.facebook.com/legal/automated_data_collection_terms> |
| "Platform APIs are the only allowable means to access data programmatically, unless you have our prior written permission." | <https://developers.facebook.com/documentation/development/terms-and-policies/automated-data-collection> |
| Storage: stored platform data must be deleted, among other cases, "When retaining the Platform Data is no longer necessary for a legitimate business purpose" (section 3.d) | <https://developers.facebook.com/terms> |

### Google
| What | Page |
|---|---|
| The Ads Transparency Center is a searchable repository of advertisers and ads served on Search, Display, Gmail and YouTube, verified advertisers or not, for "a certain time period". So ordinary ads can be **looked at** | <https://support.google.com/adspolicy/answer/13733850?hl=en&co=GENIE.CountryCode%3DIN> |
| API access exists for ads served in the EEA; outside it, Google may give access to regulators and self-regulatory organisations. **No API for us for India** | the same page |
| A public BigQuery dataset of election ads (`bigquery-public-data.google_political_ads`), "retains ads for 7 years". The post does not name India | <https://cloud.google.com/blog/topics/developers-practitioners/how-get-started-political-ads-transparency-report-dataset> |
| India: election ads need verification. The page says nothing about a report of them | <https://support.google.com/adspolicy/answer/6014595?hl=en> |
| Terms: not allowed is "using automated means to access content from any of our services" in violation of the machine-readable instructions on the pages, such as robots.txt | <https://policies.google.com/terms?hl=en-IN> |

### Could not be read
- <https://www.facebook.com/ads/library/api/> (refused, 403). What it says about confirming identity and location was seen only in a search summary.
- Meta's Ad Library terms (the address tried gave 404). What they allow us to keep or show is not known.
- <https://adstransparency.google.com/> and its political FAQ gave only menus. Whether India's election ads are in the report or dataset is **not confirmed**.
- <https://adstransparency.google.com/robots.txt> gave 404. What the machine-readable instructions of that site are is not known.

## Decision
**Closed.** What a shop wants to see is its competitors' ordinary ads, and neither Meta nor Google offers an official way for us to read those of India by program. Reading the websites by program needs Meta's written permission, which we do not have. For Google we found no documented permission, and do not take a silent robots.txt for one. We do not scrape, and we do not buy from services that do.

- A person may look at both websites. What they write into a file of their own is read by the adviser like any file.
- The political ad routes are not built: no customer has asked for political ads.
- **Open it again** if Meta or Google offers ordinary ads of India by an official route, or Meta gives written permission. Then read the terms afresh, the storage terms first.
