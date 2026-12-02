"""The session_ads table: one row per visit whose links carry ad details (see mi/placements.py, which reads it)."""

# the placement names Meta writes into a link ({{placement}}); a value that is only the start of one of these was cut off on the way
KNOWN = ("Facebook_Mobile_Feed", "Facebook_Desktop_Feed", "Facebook_Right_Column", "Facebook_Instream_Video", "Facebook_Mobile_Reels", "Facebook_Reels",
         "Facebook_Stories", "Facebook_Marketplace", "Facebook_Search", "Facebook_Search_Results", "Facebook_Video_Feeds", "Facebook_Notification", "Facebook_Profile_Feed",
         "Facebook_Groups_Feed", "Facebook_Reels_Overlay", "Instagram_Feed", "Instagram_Stories", "Instagram_Reels", "Instagram_Explore", "Instagram_Explore_Grid_Home",
         "Instagram_Profile_Feed", "Instagram_Profile_Reels", "Instagram_Search", "Instagram_Reels_Overlay", "Threads_Feed", "Whatsapp_Status", "Whatsapp_Marketing_Messages",
         "Messenger_Inbox", "Messenger_Stories", "Audience_Network_Native", "Audience_Network_Rewarded_Video", "Audience_Network_Instream_Video")
NONE, CUT, UNFILLED = "__none", "__cut", "__unfilled"
SPECIAL = {NONE: "Not recorded", CUT: "Cut-off link", UNFILLED: "Not filled in by Meta"}
BLANKS = "('--sanitized--', '_removed_')"  # what some privacy tools leave behind: no value


def placements_sql() -> str:
    known = "[" + ", ".join(f"'{k}'" for k in KNOWN) + "]"

    def first(col):
        return f"first({col} ORDER BY ts, id) FILTER (WHERE {col} IS NOT NULL) AS {col}"

    def val(key):
        return f"CASE WHEN qs(page_link, '{key}') NOT IN {BLANKS} THEN qs(page_link, '{key}') END"

    return f"""
CREATE OR REPLACE TABLE session_ads AS
WITH e AS (
  SELECT session_id, ts, id, {val('placement')} AS pl, {val('utm_medium')} AS medium, {val('audience')} AS audience, {val('media_type')} AS media_type,
    {val('utm_term')} AS adset_id, coalesce({val('utm_content')}, {val('fb_ad_id')}) AS ad_id,
    {val('utm_campaign_name')} AS campaign_name, coalesce({val('utm_adset_name')}, {val('utm_adset')}) AS adset_name, {val('utm_ad_name')} AS ad_name
  FROM events_base
  WHERE page_link LIKE '%?%' AND regexp_matches(page_link, '[?&](placement|utm_medium|utm_term|utm_content|audience|media_type|fb_ad_id)=')),
p AS (SELECT *, coalesce(pl, CASE WHEN regexp_matches(medium, '^(Facebook|Instagram)_') THEN medium END) AS placement_raw FROM e),  -- some links put it in utm_medium
s AS (
  SELECT session_id, {first('placement_raw')}, {first('audience')}, {first('media_type')}, {first('adset_id')}, {first('ad_id')}, {first('campaign_name')},
    {first('adset_name')}, {first('ad_name')}
  FROM p GROUP BY 1),
c AS (
  SELECT *, CASE WHEN placement_raw IS NULL THEN NULL
    WHEN contains(placement_raw, '{{{{') THEN '{UNFILLED}'
    WHEN list_contains({known}, placement_raw) THEN placement_raw
    WHEN ends_with(placement_raw, '_') OR len(list_filter({known}, lambda k: starts_with(k, placement_raw))) > 0 THEN '{CUT}'
    ELSE placement_raw END AS placement
  FROM s)
SELECT *, CASE WHEN placement IS NULL OR starts_with(placement, '__') THEN 'Unknown' WHEN starts_with(placement, 'Facebook') THEN 'Facebook'
    WHEN starts_with(placement, 'Instagram') THEN 'Instagram' WHEN starts_with(placement, 'Whatsapp') THEN 'WhatsApp' WHEN starts_with(placement, 'Threads') THEN 'Threads'
    WHEN starts_with(placement, 'Messenger') THEN 'Messenger' WHEN starts_with(placement, 'Audience_Network') THEN 'Audience Network' ELSE 'Other' END AS platform
FROM c;
"""
