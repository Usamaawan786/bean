import { useEffect, useState, useRef } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { motion, AnimatePresence } from "framer-motion";
import { ArrowLeft, Users, Coffee, Star, Camera, Lightbulb, TrendingUp, Loader2 } from "lucide-react";
import { useLocation } from "react-router-dom";
import NotificationBell from "@/components/community/NotificationBell";
import { Link } from "react-router-dom";
import { createPageUrl } from "@/utils";
import PostCard from "@/components/community/PostCard";
import PostComposer from "@/components/community/PostComposer";
import PostRewardCelebration from "@/components/community/PostRewardCelebration";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import PullToRefresh from "@/components/shared/PullToRefresh";
import AppHeader from "@/components/shared/AppHeader";
import { getBadgesForCustomer } from "@/components/community/UserBadge";

export default function Community() {
  const [user, setUser] = useState(null);
  const [feedTab, setFeedTab] = useState("all");
  const [headerVisible, setHeaderVisible] = useState(true);
  const [headerHeight, setHeaderHeight] = useState(0);
  const [highlightedPostId, setHighlightedPostId] = useState(null);
  const [postReward, setPostReward] = useState(null);
  const lastScrollY = useRef(0);
  const scrollRef = useRef(null);
  const headerRef = useRef(null);
  const postRefs = useRef({});

  // Read ?post= (and ?openComments=) reactively so in-app notification clicks
  // while already on this page still re-target the right post
  const location = useLocation();
  const searchParams = new URLSearchParams(location.search);
  const targetPostId = searchParams.get("post");
  const shouldOpenComments = searchParams.get("openComments") === "1";

  const queryClient = useQueryClient();
  const pendingLikes = useRef(new Set());

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const handleScroll = () => {
      const currentY = el.scrollTop;
      if (currentY < 60) {
        setHeaderVisible(true);
      } else if (currentY > lastScrollY.current + 8) {
        setHeaderVisible(false);
      } else if (currentY < lastScrollY.current - 8) {
        setHeaderVisible(true);
      }
      lastScrollY.current = currentY;
    };
    el.addEventListener("scroll", handleScroll, { passive: true });
    return () => el.removeEventListener("scroll", handleScroll);
  }, []);

  useEffect(() => {
    if (!headerRef.current) return;
    const observer = new ResizeObserver(() => {
      setHeaderHeight(headerRef.current?.offsetHeight || 0);
    });
    observer.observe(headerRef.current);
    setHeaderHeight(headerRef.current.offsetHeight);
    return () => observer.disconnect();
  }, [user]);

  useEffect(() => {
    const loadUser = async () => {
      try {
        const isAuth = await base44.auth.isAuthenticated();
        if (!isAuth) {
          setUser(null);
          return;
        }
        const u = await base44.auth.me();
        if (!u || !u.email) {
          setUser(null);
          return;
        }
        setUser(u);
      } catch (error) {
        setUser(null);
      }
    };
    loadUser();
  }, []);

  // The feed is served by a sanitized read that never returns an email address,
  // so it is safe for signed-out visitors and other members alike.
  const { data: allPosts = [], isLoading } = useQuery({
    queryKey: ["community-posts"],
    queryFn: async () => {
      const res = await base44.functions.invoke("getCommunityData", { action: "feed", limit: 50 });
      return res?.data?.posts || [];
    },
    staleTime: 30000,
  });



  // A notification may link to a post outside the "Following"/"Saved" tab or
  // outside the most recently loaded 50 posts — always switch to "All" and
  // fetch the specific post directly so it's guaranteed to be reachable.
  useEffect(() => {
    if (targetPostId) setFeedTab("all");
  }, [targetPostId]);

  const { data: targetPostFetch = [] } = useQuery({
    queryKey: ["community-target-post", targetPostId],
    queryFn: async () => {
      const res = await base44.functions.invoke("getCommunityData", { action: "post", postId: targetPostId });
      return res?.data?.post ? [res.data.post] : [];
    },
    enabled: !!targetPostId,
  });

  const { data: customers = [] } = useQuery({
    queryKey: ["community-customers"],
    queryFn: () => base44.entities.Customer.list("-created_date", 500),
    // Only a signed-in member has a customer record to read; keeps visitors' payload empty.
    enabled: !!user?.email,
  });

  const handleRefresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ["community-posts"] });
  };

  // Filter out hidden/removed posts and posts from blocked users (by user id)
  const blockedUsers = user?.blocked_users || [];
  const allFilteredPosts = allPosts.filter(post =>
    post.moderation_status !== "hidden" &&
    post.moderation_status !== "removed" &&
    !blockedUsers.includes(post.author_user_id)
  );

  const following = user?.following || [];
  const savedPostIds = user?.saved_posts || [];
  const feedFiltered = feedTab === "following"
    ? allFilteredPosts.filter(p => following.includes(p.author_user_id))
    : feedTab === "saved"
    ? allFilteredPosts.filter(p => savedPostIds.includes(p.id))
    : allFilteredPosts;

  // Pinned posts first
  const pinnedPosts = feedFiltered.filter(p => p.is_pinned);
  const otherPosts = feedFiltered.filter(p => !p.is_pinned);
  let posts = [...pinnedPosts, ...otherPosts];

  // Guarantee the notification-linked post is present even if it wasn't in
  // the initial page of posts (respecting moderation/block filters)
  if (targetPostId && !posts.some(p => p.id === targetPostId)) {
    const fetched = targetPostFetch[0];
    if (fetched && fetched.moderation_status !== "hidden" && fetched.moderation_status !== "removed" && !blockedUsers.includes(fetched.author_user_id)) {
      posts = [fetched, ...posts];
    }
  }

  // Scroll to highlighted post when posts load (must run after `posts` is computed)
  useEffect(() => {
    if (!targetPostId || !posts.length) return;
    setHighlightedPostId(targetPostId);
    setTimeout(() => {
      const el = postRefs.current[targetPostId];
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      setTimeout(() => setHighlightedPostId(null), 3000);
    }, 300);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetPostId, posts.length]);

  const createPostMutation = useMutation({
    mutationFn: async (postData) => {
      // AI-powered content moderation
      const moderationResult = await base44.integrations.Core.InvokeLLM({
        prompt: `Analyze this community post for inappropriate content including hate speech, spam, profanity, threats, or harassment. 

Post content: "${postData.content}"

Respond with JSON indicating if the content is safe or should be flagged.`,
        response_json_schema: {
          type: "object",
          properties: {
            is_safe: { type: "boolean" },
            confidence: { type: "string", enum: ["high", "medium", "low"] },
            reason: { type: "string" }
          }
        }
      });

      const moderationStatus = moderationResult.is_safe ? "approved" : "flagged";
      const flaggedReason = moderationResult.is_safe ? null : moderationResult.reason;

      // Compute badges for this user from the customers cache
      const myCustomer = customers.find(c => c.created_by === user.email || c.user_email === user.email);
      const myBadges = getBadgesForCustomer(myCustomer);

      const { _mentionMap, ...cleanPostData } = postData;
      return base44.entities.CommunityPost.create({
        ...cleanPostData,
        author_user_id: user.id,
        author_email: user.email,
        author_name: myCustomer?.is_bean_official ? (myCustomer.display_name || "Bean") : (user.display_name || user.full_name || user.email.split("@")[0]),
        author_profile_picture: user.profile_picture || null,
        author_badges: myBadges,
        likes_count: 0,
        liked_by: [],
        moderation_status: moderationStatus,
        flagged_reason: flaggedReason,
        reported_by: []
      });
    },
    onSuccess: async (newPost, postData) => {
      queryClient.invalidateQueries({ queryKey: ["community-posts"] });

      // First post in a rolling 24 hours earns 5 points (server-enforced)
      base44.functions
        .invoke("rewardCommunityPost", { postId: newPost?.id })
        .then((res) => {
          if (res?.data?.awarded) {
            setPostReward({ points: res.data.points, balance: res.data.balance });
            queryClient.invalidateQueries({ queryKey: ["community-customers"] });
          }
        })
        .catch(() => {});

      // _mentionMap is { nameKey: memberId } built by MentionTextarea. The server
      // resolves each member and sends the mention notification.
      const mentionMap = postData._mentionMap || {};
      const mentionedUserIds = [...new Set(Object.values(mentionMap).filter(Boolean))];
      if (!mentionedUserIds.length) return;

      base44.functions
        .invoke("communityComment", {
          action: "notifyMentions",
          postId: newPost?.id || null,
          userIds: mentionedUserIds,
        })
        .catch(() => {});
    }
  });

  const likeMutation = useMutation({
    mutationFn: async ({ post, currentUser }) => {
      if (!currentUser?.email) throw new Error("Not authenticated");
      // The function also notifies the author, so their email never reaches this page.
      await base44.functions.invoke("likePost", { postId: post.id });
    },
    onMutate: async ({ post, currentUser }) => {
      if (!currentUser?.email) return;
      pendingLikes.current.add(post.id);
      await queryClient.cancelQueries({ queryKey: ["community-posts"] });
      const previous = queryClient.getQueryData(["community-posts"]);
      queryClient.setQueryData(["community-posts"], old =>
        old?.map(p => p.id === post.id
          ? { ...p, i_liked: !post.i_liked, likes_count: (post.likes_count || 0) + (post.i_liked ? -1 : 1) }
          : p
        )
      );
      return { previous };
    },
    onError: (err, variables, context) => {
      pendingLikes.current.delete(variables?.post?.id);
      if (context?.previous) queryClient.setQueryData(["community-posts"], context.previous);
    },
    onSettled: (data, error, variables) => {
      pendingLikes.current.delete(variables?.post?.id);
    },
  });

  const deletePostMutation = useMutation({
    mutationFn: async (post) => {
      // Deletes the post and its comments in one guarded server-side step.
      await base44.functions.invoke("communityComment", { action: "deleteThread", postId: post.id });
    },
    onMutate: async (post) => {
      await queryClient.cancelQueries({ queryKey: ["community-posts"] });
      const previous = queryClient.getQueryData(["community-posts"]);
      queryClient.setQueryData(["community-posts"], old => old?.filter(p => p.id !== post.id));
      return { previous };
    },
    onError: (err, variables, context) => {
      queryClient.setQueryData(["community-posts"], context.previous);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["community-posts"] });
    }
  });

  const reportPostMutation = useMutation({
    mutationFn: async (post) => {
      return base44.functions.invoke("reportPost", { postId: post.id });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["community-posts"] });
    }
  });

  const reactionMutation = useMutation({
    mutationFn: async ({ post, emoji }) => {
      // Use backend function to bypass RLS
      return base44.functions.invoke("reactToPost", { postId: post.id, emoji });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["community-posts"] });
    }
  });

  const handleBlockUser = async (userIdToBlock) => {
    const currentBlockedUsers = user.blocked_users || [];
    await base44.auth.updateMe({
      blocked_users: [...new Set([...currentBlockedUsers, userIdToBlock])]
    });
    const updatedUser = await base44.auth.me();
    setUser(updatedUser);
    await queryClient.invalidateQueries({ queryKey: ["community-posts"] });
  };

  const handleFollow = async (targetUserId) => {
    if (!user) return;
    const isFollowing = (user.following || []).includes(targetUserId);
    await base44.functions.invoke("followUser", { targetUserId, action: isFollowing ? "unfollow" : "follow" });
    const updatedUser = await base44.auth.me();
    setUser(updatedUser);
  };

  const handleSavePost = async (postId) => {
    if (!user) return;
    const saved = user.saved_posts || [];
    const isSaved = saved.includes(postId);
    await base44.auth.updateMe({ saved_posts: isSaved ? saved.filter(id => id !== postId) : [...saved, postId] });
    const updatedUser = await base44.auth.me();
    setUser(updatedUser);
  };

  const editPostMutation = useMutation({
    mutationFn: ({ id, data }) => base44.entities.CommunityPost.update(id, data),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["community-posts"] })
  });



  return (
    <>
    <PullToRefresh onRefresh={handleRefresh}>
      <div ref={scrollRef} className="h-screen overflow-y-auto overflow-x-hidden bg-gradient-to-b from-[var(--bg-primary)] to-[var(--bg-secondary)] w-screen">
        {/* Header */}
        <div
          ref={headerRef}
          className="bg-gradient-to-br from-white dark:from-[var(--bg-card)] to-[#F5F1ED] dark:to-[var(--bg-elevated)] border-b border-[#E8DED8] dark:border-[var(--border-light)] fixed top-0 left-0 right-0 z-10 shadow-sm select-none transition-transform duration-200"
          style={{ transform: headerVisible ? 'translateY(0)' : `translateY(-${headerHeight}px)` }}
        >
          <div className="relative max-w-lg mx-auto px-5 pt-6 pb-4">
            <Link 
              to={createPageUrl("Home")}
              className="inline-flex items-center gap-1 text-[#8B7355] text-sm mb-4 hover:text-[#5C4A3A] transition-colors"
            >
              <ArrowLeft className="h-4 w-4" />
              Back
            </Link>
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <div className="rounded-2xl bg-gradient-to-br from-[#EDE3DF] to-[#E0D5CE] p-3 shadow-md flex-shrink-0">
                  <Users className="h-6 w-6 text-[#8B7355]" />
                </div>
                <div className="min-w-0">
                  <h1 className="text-2xl font-bold text-[#5C4A3A]">Community</h1>
                  <p className="text-sm text-[#8B7355] truncate">Share your coffee moments</p>
                </div>
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                {user && <NotificationBell userEmail={user.email} />}
                {user?.role === "admin" && (
                  <div className="flex gap-2">
                    <Link to="/AdminCommunity">
                      <button className="bg-gradient-to-r from-amber-400 to-yellow-400 hover:from-amber-500 hover:to-yellow-500 px-3 py-2 rounded-xl text-xs font-medium text-amber-900 transition-colors shadow-md whitespace-nowrap">
                        📌 Manage
                      </button>
                    </Link>
                    <Link to={createPageUrl("Moderation")}>
                      <button className="bg-gradient-to-r from-[#EDE3DF] to-[#E0D5CE] hover:from-[#E8DED8] hover:to-[#DCCEC8] px-3 py-2 rounded-xl text-xs font-medium text-[#5C4A3A] transition-colors shadow-md whitespace-nowrap">
                        Moderation
                      </button>
                    </Link>
                  </div>
                )}
              </div>
            </div>
            {user && (
              <div className="flex gap-2 mt-3">
                <button
                  onClick={() => setFeedTab("all")}
                  className={`px-4 py-1.5 rounded-xl text-sm font-medium transition-colors ${
                    feedTab === "all" ? "bg-[#8B7355] text-white" : "bg-[#F5EBE8] text-[#8B7355] hover:bg-[#EDE8E3]"
                  }`}
                >All</button>
                <button
                  onClick={() => setFeedTab("following")}
                  className={`px-4 py-1.5 rounded-xl text-sm font-medium transition-colors ${
                    feedTab === "following" ? "bg-[#8B7355] text-white" : "bg-[#F5EBE8] text-[#8B7355] hover:bg-[#EDE8E3]"
                  }`}
                >Following</button>
                <button
                  onClick={() => setFeedTab("saved")}
                  className={`px-4 py-1.5 rounded-xl text-sm font-medium transition-colors ${
                    feedTab === "saved" ? "bg-[#8B7355] text-white" : "bg-[#F5EBE8] text-[#8B7355] hover:bg-[#EDE8E3]"
                  }`}
                >Saved</button>
              </div>
            )}
          </div>
        </div>

        {/* Main Content */}
        <div className="w-full max-w-lg mx-auto px-5 pb-24 space-y-4 overflow-hidden" style={{ paddingTop: headerHeight }}>
          {user ? (
            <PostComposer 
              onPost={createPostMutation.mutate}
              userName={user?.display_name || user?.full_name}
              currentUserEmail={user?.email}
              currentUserId={user?.id}
            />
          ) : (
            <div className="bg-white rounded-3xl border border-[#E8DED8] p-6 text-center">
              <Users className="h-10 w-10 text-[#8B7355] mx-auto mb-3" />
              <h3 className="font-bold text-[#5C4A3A] mb-2">Join the Conversation</h3>
              <p className="text-sm text-[#8B7355] mb-4">Sign in to share your coffee moments with the community</p>
              <Button 
                onClick={() => base44.auth.redirectToLogin(window.location.pathname)}
                className="bg-[#8B7355] hover:bg-[#6B5744] text-white"
              >
                Sign In to Post
              </Button>
            </div>
          )}
          
          {isLoading ? (
            <div className="space-y-4">
              {[1, 2, 3].map(i => (
                <div key={i} className="bg-white rounded-3xl h-32 animate-pulse" />
              ))}
            </div>
          ) : posts.length === 0 ? (
            <div className="text-center py-12">
              <Coffee className="h-12 w-12 text-stone-300 mx-auto mb-4" />
              <p className="text-stone-500">No posts yet. Be the first to share!</p>
            </div>
          ) : (
            <AnimatePresence>
              {posts.map((post, i) => (
                <motion.div
                  key={post.id}
                  ref={(el) => { postRefs.current[post.id] = el; }}
                  initial={{ opacity: 0, y: 20 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: i * 0.05 }}
                  className={highlightedPostId === post.id ? "ring-2 ring-[#8B7355] rounded-3xl transition-all duration-500" : ""}
                >
                  <PostCard
                    post={post}
                    currentUserEmail={user?.email}
                    currentUser={user}
                    currentUserFollowing={user?.following || []}
                    currentUserSavedPosts={user?.saved_posts || []}
                    onLike={(post) => likeMutation.mutate({ post, currentUser: user })}
                    onReport={reportPostMutation.mutate}
                    onReaction={(post, emoji) => reactionMutation.mutate({ post, emoji })}
                    onBlock={handleBlockUser}
                    onFollow={handleFollow}
                    onSave={handleSavePost}
                    onEdit={(id, data) => editPostMutation.mutate({ id, data })}
                    onDelete={deletePostMutation.mutate}
                    autoOpenComments={shouldOpenComments && targetPostId === post.id}
                    />
                </motion.div>
              ))}
            </AnimatePresence>
          )}
        </div>
      </div>
    </PullToRefresh>

    <AnimatePresence>
      {postReward && (
        <PostRewardCelebration
          points={postReward.points}
          balance={postReward.balance}
          onClose={() => setPostReward(null)}
        />
      )}
    </AnimatePresence>
    </>
  );
}