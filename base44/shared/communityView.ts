// Shapes community records for public consumption: never emits an email address.
// Everything here is what a signed-out visitor or another member is allowed to see.

const stripMentionEmails = (content) =>
  typeof content === "string" ? content.replace(/\[[^\]]*@[^\]]*\]/g, "") : "";

export function publicPost(post, viewer, extras = {}) {
  const likedBy = Array.isArray(post.liked_by) ? post.liked_by : [];
  const reportedBy = Array.isArray(post.reported_by) ? post.reported_by : [];
  const reactions = post.reactions && typeof post.reactions === "object" ? post.reactions : {};

  const reactionCounts = {};
  const myReactions = [];
  for (const [emoji, list] of Object.entries(reactions)) {
    const arr = Array.isArray(list) ? list : [];
    reactionCounts[emoji] = arr.length;
    if (viewer?.email && arr.includes(viewer.email)) myReactions.push(emoji);
  }

  const pollOptions = (Array.isArray(post.poll_options) ? post.poll_options : []).map((o) => {
    const voters = Array.isArray(o.voted_by) ? o.voted_by : [];
    return {
      id: o.id,
      text: o.text,
      count: voters.length,
      voters: voters.slice(0, 20).map((v) => ({ name: v.name || "Member", picture: v.picture || null })),
      my_vote: !!(viewer?.email && voters.some((v) => v.email === viewer.email)),
    };
  });

  return {
    id: post.id,
    author_user_id: post.author_user_id || post.created_by_id || null,
    author_name: post.author_name || "Coffee Lover",
    author_profile_picture: post.author_profile_picture || null,
    author_badges: Array.isArray(post.author_badges) ? post.author_badges : [],
    is_bean_official: !!extras.isBeanOfficial,
    content: stripMentionEmails(post.content),
    image_url: post.image_url || null,
    video_url: post.video_url || null,
    post_type: post.post_type || "general",
    likes_count: likedBy.length,
    comments_count: extras.commentsCount ?? post.comments_count ?? 0,
    moderation_status: post.moderation_status || "approved",
    is_pinned: !!post.is_pinned,
    admin_label: post.admin_label || null,
    poll_question: post.poll_question || null,
    poll_ends_at: post.poll_ends_at || null,
    poll_options: pollOptions,
    created_date: post.created_date,
    i_liked: !!(viewer?.email && likedBy.includes(viewer.email)),
    has_reported: !!(viewer?.email && reportedBy.includes(viewer.email)),
    is_mine: !!(viewer && (post.created_by_id === viewer.id || post.author_user_id === viewer.id)),
    reaction_counts: reactionCounts,
    my_reactions: myReactions,
    top_comment: extras.topComment || null,
    // Only ever filled for an admin caller; never for members or visitors.
    admin_author_email: extras.adminEmail || null,
  };
}

export function publicComment(comment, viewer) {
  const likedBy = Array.isArray(comment.liked_by) ? comment.liked_by : [];
  return {
    id: comment.id,
    post_id: comment.post_id,
    author_user_id: comment.author_user_id || comment.created_by_id || null,
    author_name: comment.author_name || "Member",
    author_profile_picture: comment.author_profile_picture || null,
    content: stripMentionEmails(comment.content),
    likes_count: likedBy.length,
    parent_comment_id: comment.parent_comment_id || null,
    reply_to_author: comment.reply_to_author || null,
    created_date: comment.created_date,
    i_liked: !!(viewer?.email && likedBy.includes(viewer.email)),
    is_mine: !!(viewer && (comment.created_by_id === viewer.id || comment.author_user_id === viewer.id)),
  };
}

export function displayNameFor(user) {
  if (!user) return "Member";
  return user.display_name || user.full_name || "Member";
}

export function rateLimit(error) {
  if (error?.status === 429) {
    const headers = error.originalError?.response?.headers ?? error.response?.headers;
    return Response.json({ error: error.message }, {
      status: 429,
      headers: { "Retry-After": headers?.get?.("retry-after") ?? "60" },
    });
  }
  return null;
}